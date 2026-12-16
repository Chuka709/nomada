package mn.nomada.stream.sink;

import com.google.protobuf.InvalidProtocolBufferException;
import com.google.protobuf.Timestamp;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Savepoint;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import mn.nomada.schemas.device.v1.CommandResultStatus;
import mn.nomada.schemas.device.v1.DeviceCommandResult;
import mn.nomada.stream.Stats;
import mn.nomada.stream.Topics;
import mn.nomada.stream.dlq.Dlq;
import mn.nomada.stream.dlq.DlqWriter;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * {@code device.command.results} → PostgreSQL {@code app.apply_command_result()} (ADR-0015 3/4).
 * Login нь {@code gps_command_status}-ийн гишүүн: хүснэгтэд шууд эрхгүй, төлөвийн шилжилтийг функц
 * шалгана (зөвхөн урагш, давталт өөрчлөхгүй) — тиймээс багцыг бүхэлд нь дахин оролдох нь аюулгүй.
 *
 * <p>Багц бүр нэг transaction. Мөр бүр savepoint-той: сангийн утгын алдаа (22xxx, 23xxx — дахин
 * оролдоход өөрчлөгдөхгүй) гарсан мөрийг {@code stream.dlq}-д бичиж үргэлжлүүлнэ, нэг муу мөр
 * partition-ийг түгжихгүй (docs/12). Холболт, timeout, эрхийн алдаа — шидэж, бүх багцыг дахин.
 */
public final class CommandStatusSink implements BatchingConsumer.Handler, AutoCloseable {

  /** Шинэ холболт нээнэ (тестэд солино). */
  @FunctionalInterface
  public interface ConnectionFactory {
    Connection open() throws SQLException;
  }

  private static final Logger LOG = LoggerFactory.getLogger(CommandStatusSink.class);
  private static final String SQL = "SELECT app.apply_command_result(?::uuid, ?::uuid, ?, ?, ?, ?)";
  private static final int QUERY_TIMEOUT_SECONDS = 15;

  private final ConnectionFactory connections;
  private final DlqWriter dlq;
  private final Stats stats;
  private @Nullable Connection connection;

  public CommandStatusSink(ConnectionFactory connections, DlqWriter dlq, Stats stats) {
    this.connections = connections;
    this.dlq = dlq;
    this.stats = stats;
  }

  private record Result(ConsumerRecord<String, byte[]> source, DeviceCommandResult value) {}

  @Override
  public void handle(List<ConsumerRecord<String, byte[]>> batch) throws Exception {
    List<Result> results = new ArrayList<>(batch.size());
    List<ProducerRecord<String, byte[]>> dead = new ArrayList<>();
    for (ConsumerRecord<String, byte[]> record : batch) {
      if (record.value() == null) {
        continue;
      }
      DeviceCommandResult value;
      try {
        value = DeviceCommandResult.parseFrom(record.value());
      } catch (InvalidProtocolBufferException e) {
        dead.add(toDlq(record, Dlq.Reason.PROTOBUF, "protobuf задрахгүй"));
        continue;
      }
      String invalid = invalid(value);
      if (invalid != null) {
        Dlq.Reason reason = invalid.startsWith("id") ? Dlq.Reason.INVALID_ID : Dlq.Reason.INVALID;
        dead.add(toDlq(record, reason, invalid));
        continue;
      }
      results.add(new Result(record, value));
    }
    if (!results.isEmpty()) {
      apply(results, dead);
    }
    // Offset commit-оос өмнө (BatchingConsumer) DLQ-д баталгаатай бичнэ; алдаа гарвал бүх багцыг
    // дахин — функц давталтыг өөрчлөхгүй.
    if (!dead.isEmpty()) {
      dlq.write(dead);
      stats.dlq.add(dead.size());
      LOG.warn("command-status: {} мөр алгасаж stream.dlq-д бичлээ", dead.size());
    }
  }

  private void apply(List<Result> results, List<ProducerRecord<String, byte[]>> dead)
      throws SQLException {
    Connection c = connection();
    long applied = 0;
    long stale = 0;
    long unknown = 0;
    List<ProducerRecord<String, byte[]>> rejected = new ArrayList<>();
    try (PreparedStatement ps = c.prepareStatement(SQL)) {
      ps.setQueryTimeout(QUERY_TIMEOUT_SECONDS);
      for (Result r : results) {
        DeviceCommandResult v = r.value();
        Savepoint sp = c.setSavepoint();
        try {
          ps.setString(1, v.getTenantId());
          ps.setString(2, v.getCommandId());
          ps.setString(3, status(v.getStatus()));
          ps.setObject(4, toOffsetDateTime(v.getAt()));
          ps.setString(5, v.getResponse());
          ps.setString(6, v.getError());
          String outcome;
          try (ResultSet rs = ps.executeQuery()) {
            rs.next();
            outcome = rs.getString(1);
          }
          c.releaseSavepoint(sp);
          switch (outcome == null ? "" : outcome) {
            case "applied" -> applied++;
            case "stale" -> stale++;
            default -> {
              unknown++;
              LOG.debug("command-status: команд {} PostgreSQL-д алга", v.getCommandId());
            }
          }
        } catch (SQLException e) {
          if (!isDataError(e)) {
            throw e;
          }
          c.rollback(sp);
          rejected.add(toDlq(r.source(), Dlq.Reason.REJECTED, String.valueOf(e.getMessage())));
        }
      }
      c.commit();
    } catch (SQLException e) {
      rollbackQuietly(c);
      closeQuietly();
      throw e;
    }
    dead.addAll(rejected);
    stats.commandResultsApplied.add(applied);
    stats.commandResultsStale.add(stale);
    stats.commandResultsUnknown.add(unknown);
  }

  /** Дахин оролдоход өөрчлөгдөхгүй алдаа: буруу утга (22), хязгаарлалт (23). */
  static boolean isDataError(SQLException e) {
    String state = e.getSQLState();
    return state != null && (state.startsWith("22") || state.startsWith("23"));
  }

  /** null = зөв; эс бөгөөс шалтгаан ("id…" — UUID биш). */
  static @Nullable String invalid(DeviceCommandResult v) {
    if (!isUuid(v.getTenantId()) || !isUuid(v.getCommandId())) {
      return "id: tenant_id/command_id UUID биш";
    }
    if (v.getStatus() != CommandResultStatus.COMMAND_RESULT_STATUS_SENT
        && v.getStatus() != CommandResultStatus.COMMAND_RESULT_STATUS_RESPONDED
        && v.getStatus() != CommandResultStatus.COMMAND_RESULT_STATUS_FAILED) {
      return "төлөв тодорхойгүй: " + v.getStatusValue();
    }
    if (!v.hasAt() || (v.getAt().getSeconds() == 0 && v.getAt().getNanos() == 0)) {
      return "at алга";
    }
    return null;
  }

  private static boolean isUuid(String s) {
    if (s.length() != 36) {
      return false;
    }
    try {
      UUID.fromString(s);
      return true;
    } catch (IllegalArgumentException e) {
      return false;
    }
  }

  static String status(CommandResultStatus s) {
    return switch (s) {
      case COMMAND_RESULT_STATUS_SENT -> "sent";
      case COMMAND_RESULT_STATUS_RESPONDED -> "responded";
      case COMMAND_RESULT_STATUS_FAILED -> "failed";
      default -> throw new IllegalArgumentException("төлөв: " + s);
    };
  }

  private static OffsetDateTime toOffsetDateTime(Timestamp t) {
    return Instant.ofEpochSecond(t.getSeconds(), t.getNanos()).atOffset(ZoneOffset.UTC);
  }

  private Connection connection() throws SQLException {
    Connection c = connection;
    if (c == null || c.isClosed()) {
      c = connections.open();
      c.setAutoCommit(false);
      connection = c;
    }
    return c;
  }

  private static void rollbackQuietly(Connection c) {
    try {
      c.rollback();
    } catch (SQLException e) {
      LOG.debug("command-status: rollback", e);
    }
  }

  private void closeQuietly() {
    Connection c = connection;
    connection = null;
    if (c != null) {
      try {
        c.close();
      } catch (SQLException e) {
        LOG.debug("command-status: холболт хаах", e);
      }
    }
  }

  private static ProducerRecord<String, byte[]> toDlq(
      ConsumerRecord<String, byte[]> source, Dlq.Reason reason, String detail) {
    return new ProducerRecord<>(
        Topics.STREAM_DLQ,
        null,
        source.key(),
        source.value(),
        Dlq.headers(
            Dlq.Stage.COMMAND_STATUS,
            reason,
            detail,
            source.topic(),
            source.partition(),
            source.offset(),
            System.currentTimeMillis()));
  }

  @Override
  public void close() {
    closeQuietly();
  }
}
