package mn.nomada.stream.alerts;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.google.protobuf.InvalidProtocolBufferException;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Savepoint;
import java.sql.Types;
import java.time.Clock;
import java.time.Duration;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import mn.nomada.schemas.alert.v1.AlertEvent;
import mn.nomada.schemas.alert.v1.AlertSensor;
import mn.nomada.stream.Records;
import mn.nomada.stream.Topics;
import mn.nomada.stream.dlq.Dlq;
import mn.nomada.stream.dlq.DlqWriter;
import mn.nomada.stream.sink.BatchingConsumer;
import mn.nomada.stream.sink.CentrifugoClient;
import mn.nomada.stream.sink.PgSession;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * {@code alert.events} → PostgreSQL {@code alerts} → дэлгэцийн цонх (ADR-0019 §6–7).
 *
 * <p>Хадгалалт баталгаатай: функц давталтад өөрчлөхгүй тул багцыг дахин оролдоно; утгын алдаатай
 * мөр {@code stream.dlq}-д. Цонх нь хадгалсны <b>дараа</b>, нэг удаа: Centrifugo унасан ч төв рүү
 * бичих нь зогсохгүй, вэб төвийг үе үе асууж алдсаныг нөхнө.
 */
public final class AlertSink implements BatchingConsumer.Handler, AutoCloseable {

  private static final Logger LOG = LoggerFactory.getLogger(AlertSink.class);
  private static final ObjectMapper JSON = new ObjectMapper();
  private static final String APPLY_SQL =
      "SELECT app.apply_alert_event(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb)";
  private static final String RECIPIENTS_SQL =
      "SELECT r.unit_name, r.user_ids, app.alert_message(?, ?, ?) FROM app.alert_recipients(?, ?) r";
  private static final String PARTITIONS_SQL = "SELECT app.maintain_alert_partitions()";
  private static final int QUERY_TIMEOUT_SECONDS = 15;
  private static final Duration PARTITIONS_EVERY = Duration.ofHours(12);

  /** Нэг HTTP хүсэлтийн цонх: олон хэрэглэгчтэй tenant-д ч бие нь хэт томрохгүй. */
  private static final int POPUPS_PER_REQUEST = 100;

  /** Хэрэглэгчийн хувийн сувгийн namespace. API-ийн токен олгогчтой ижил нэр. */
  static final String NAMESPACE = "alerts";

  private final PgSession pg;
  private final DlqWriter dlq;
  private final @Nullable CentrifugoClient centrifugo;
  private final Duration popupMaxAge;
  private final Clock clock;
  private final AlertStats stats;
  private long nextPartitions;

  /**
   * @param centrifugo null — цонхгүй
   * @param popupMaxAge процесс зогсоод сэргэхэд үүнээс хуучин анхааруулга цонхоор гарахгүй
   */
  public AlertSink(
      PgSession.ConnectionFactory connections,
      DlqWriter dlq,
      @Nullable CentrifugoClient centrifugo,
      Duration popupMaxAge,
      Clock clock,
      AlertStats stats) {
    this.pg = new PgSession(connections);
    this.dlq = dlq;
    this.centrifugo = centrifugo;
    this.popupMaxAge = popupMaxAge;
    this.clock = clock;
    this.stats = stats;
  }

  /** Бичих боломжтой мөр: UUID-ууд задарсан. */
  private record Row(
      ConsumerRecord<String, byte[]> source,
      AlertEvent event,
      UUID tenant,
      UUID id,
      UUID rule,
      UUID unit) {}

  @Override
  public void handle(List<ConsumerRecord<String, byte[]>> batch) throws Exception {
    List<Row> rows = new ArrayList<>(batch.size());
    List<ProducerRecord<String, byte[]>> dead = new ArrayList<>();
    for (ConsumerRecord<String, byte[]> record : batch) {
      if (record.value() == null) {
        continue;
      }
      try {
        AlertEvent e = AlertEvent.parseFrom(record.value());
        rows.add(
            new Row(
                record,
                e,
                UUID.fromString(e.getTenantId()),
                UUID.fromString(e.getAlertId()),
                UUID.fromString(e.getRuleId()),
                UUID.fromString(e.getUnitId())));
      } catch (InvalidProtocolBufferException e) {
        dead.add(toDlq(record, Dlq.Reason.PROTOBUF, String.valueOf(e.getMessage())));
      } catch (IllegalArgumentException e) {
        dead.add(toDlq(record, Dlq.Reason.INVALID_ID, String.valueOf(e.getMessage())));
      }
    }
    List<Row> created = rows.isEmpty() ? List.of() : store(rows, dead);
    // Offset commit-оос өмнө: DLQ бичигдэхгүй бол бүх багцыг дахин (функц давталтад өөрчлөхгүй).
    if (!dead.isEmpty()) {
      dlq.write(dead);
      stats.rejected.increment(dead.size());
      LOG.warn("alerts: {} мөр алгасаж stream.dlq-д бичлээ", dead.size());
    }
    notify(created);
  }

  /** Буцаах утга: шинээр үүссэн анхааруулгууд. */
  private List<Row> store(List<Row> rows, List<ProducerRecord<String, byte[]>> dead)
      throws SQLException {
    List<Row> created = new ArrayList<>();
    List<ProducerRecord<String, byte[]>> rejected = new ArrayList<>();
    try {
      Connection c = pg.get();
      partitions(c);
      try (PreparedStatement ps = c.prepareStatement(APPLY_SQL)) {
        ps.setQueryTimeout(QUERY_TIMEOUT_SECONDS);
        for (Row row : rows) {
          Savepoint sp = c.setSavepoint();
          try {
            bind(ps, row);
            try (ResultSet rs = ps.executeQuery()) {
              rs.next();
              if ("created".equals(rs.getString(1))) {
                created.add(row);
              }
            }
            c.releaseSavepoint(sp);
          } catch (SQLException e) {
            if (!PgSession.isDataError(e)) {
              throw e;
            }
            c.rollback(sp);
            rejected.add(toDlq(row.source(), Dlq.Reason.REJECTED, String.valueOf(e.getMessage())));
          }
        }
      }
      c.commit();
    } catch (SQLException e) {
      pg.reset();
      throw e;
    }
    dead.addAll(rejected);
    stats.stored.increment(created.size());
    return created;
  }

  private static void bind(PreparedStatement ps, Row row) throws SQLException {
    AlertEvent e = row.event();
    ps.setObject(1, row.tenant());
    ps.setObject(2, row.id());
    ps.setObject(3, row.rule());
    ps.setInt(4, e.getRuleVersion());
    ps.setString(5, e.getRuleName());
    ps.setString(6, e.getSeverity());
    ps.setObject(7, row.unit());
    ps.setObject(8, Records.instant(e.getStartedAt()).atOffset(ZoneOffset.UTC));
    ps.setObject(9, Records.instant(e.getFiredAt()).atOffset(ZoneOffset.UTC));
    if (e.hasEndedAt()) {
      ps.setObject(10, Records.instant(e.getEndedAt()).atOffset(ZoneOffset.UTC));
    } else {
      ps.setNull(10, Types.TIMESTAMP_WITH_TIMEZONE);
    }
    if (e.hasLatitude() && e.hasLongitude()) {
      ps.setDouble(11, e.getLatitude());
      ps.setDouble(12, e.getLongitude());
    } else {
      ps.setNull(11, Types.DOUBLE);
      ps.setNull(12, Types.DOUBLE);
    }
    if (e.hasMaxSpeedKmh()) {
      ps.setFloat(13, (float) e.getMaxSpeedKmh());
    } else {
      ps.setNull(13, Types.REAL);
    }
    ps.setBoolean(14, e.getLate());
    ps.setString(15, e.getSensorsCount() == 0 ? null : sensors(e).toString());
  }

  /** OpenAPI {@code AlertSensor}: {@code alerts.sensors} ба цонхонд. */
  private static ArrayNode sensors(AlertEvent e) {
    ArrayNode all = JSON.createArrayNode();
    for (AlertSensor s : e.getSensorsList()) {
      all.addObject()
          .put("name", s.getName())
          .put("kind", s.getKind().isEmpty() ? "custom" : s.getKind())
          .put("unit", s.getUnit())
          .put("op", s.getOp())
          .put("limit", s.getLimit())
          .put("value", s.getValue());
    }
    return all;
  }

  /** Дараагийн саруудын хуваалт, 13 сараас хуучныг устгах. Багцын transaction-аас тусдаа. */
  private void partitions(Connection c) throws SQLException {
    if (clock.millis() < nextPartitions) {
      return;
    }
    try (PreparedStatement ps = c.prepareStatement(PARTITIONS_SQL)) {
      ps.setQueryTimeout(QUERY_TIMEOUT_SECONDS);
      try (ResultSet rs = ps.executeQuery()) {
        rs.next();
        if (rs.getInt(1) > 0) {
          LOG.info("alerts: {} хуваалт шинэчлэгдлээ", rs.getInt(1));
        }
      }
    }
    c.commit();
    nextPartitions = clock.millis() + PARTITIONS_EVERY.toMillis();
  }

  /** Алдаа нь багцыг зогсоохгүй: анхааруулга төвд аль хэдийн орсон. */
  private void notify(List<Row> created) throws InterruptedException {
    CentrifugoClient client = centrifugo;
    if (client == null) {
      return;
    }
    long oldest = clock.millis() - popupMaxAge.toMillis();
    List<Row> fresh =
        created.stream()
            .filter(r -> !r.event().getLate() && !r.event().hasEndedAt())
            .filter(r -> Records.instant(r.event().getServerTime()).toEpochMilli() >= oldest)
            .toList();
    for (int i = 0; i < fresh.size(); i += POPUPS_PER_REQUEST) {
      send(client, fresh.subList(i, Math.min(i + POPUPS_PER_REQUEST, fresh.size())));
    }
  }

  private void send(CentrifugoClient client, List<Row> fresh) throws InterruptedException {
    try {
      List<Row> sent = new ArrayList<>();
      ArrayNode commands = commands(fresh, sent);
      if (commands.isEmpty()) {
        return;
      }
      JsonNode replies = client.batch(commands);
      long now = clock.millis();
      for (int i = 0; i < replies.size(); i++) {
        JsonNode error = replies.get(i).get("error");
        if (error != null) {
          stats.popupErrors.increment();
          LOG.warn("alerts: цонх татгалзагдлаа: {}", error);
          continue;
        }
        stats.popups.increment();
        AlertStats.record(
            stats.popupLatency,
            now - Records.instant(sent.get(i).event().getServerTime()).toEpochMilli());
      }
    } catch (SQLException | java.io.IOException e) {
      pg.reset();
      stats.popupErrors.increment(fresh.size());
      LOG.warn("alerts: {} цонх илгээгдсэнгүй (төвд байгаа): {}", fresh.size(), e.toString());
    }
  }

  /** Хүлээн авагчийг илгээх мөчид тооцно: эрх нь хасагдсан хүнд очихгүй (ADR-0019 §7). */
  private ArrayNode commands(List<Row> fresh, List<Row> sent) throws SQLException {
    ArrayNode commands = JSON.createArrayNode();
    Connection c = pg.get();
    try (PreparedStatement ps = c.prepareStatement(RECIPIENTS_SQL)) {
      ps.setQueryTimeout(QUERY_TIMEOUT_SECONDS);
      for (Row row : fresh) {
        ps.setObject(1, row.tenant());
        ps.setObject(2, row.id());
        ps.setObject(3, Records.instant(row.event().getStartedAt()).atOffset(ZoneOffset.UTC));
        ps.setObject(4, row.tenant());
        ps.setObject(5, row.unit());
        try (ResultSet rs = ps.executeQuery()) {
          if (!rs.next()) {
            continue; // машин устсан
          }
          UUID[] users = (UUID[]) rs.getArray(2).getArray();
          if (users.length == 0) {
            continue;
          }
          ObjectNode broadcast = commands.addObject().putObject("broadcast");
          ArrayNode channels = broadcast.putArray("channels");
          for (UUID user : users) {
            channels.add(channel(row.tenant(), user));
          }
          broadcast.putObject("data").set("alert", view(row, rs.getString(1), rs.getString(3)));
          sent.add(row);
        }
      }
    }
    c.commit();
    return commands;
  }

  static String channel(UUID tenant, UUID user) {
    return NAMESPACE + ":" + tenant + ":" + user;
  }

  /** OpenAPI {@code AlertPopup}. */
  private static ObjectNode view(Row row, String unitName, @Nullable String message) {
    AlertEvent e = row.event();
    ObjectNode n = JSON.createObjectNode();
    n.put("id", row.id().toString());
    n.put("rule_name", e.getRuleName());
    n.put("severity", e.getSeverity());
    n.put("unit_id", row.unit().toString());
    n.put("unit_name", unitName);
    n.put("started_at", Records.instant(e.getStartedAt()).toString());
    n.put("fired_at", Records.instant(e.getFiredAt()).toString());
    n.set("sensors", sensors(e));
    n.put("message", message);
    return n;
  }

  private static ProducerRecord<String, byte[]> toDlq(
      ConsumerRecord<String, byte[]> source, Dlq.Reason reason, String detail) {
    return new ProducerRecord<>(
        Topics.STREAM_DLQ,
        null,
        source.key(),
        source.value(),
        Dlq.headers(
            Dlq.Stage.ALERTS,
            reason,
            detail,
            source.topic(),
            source.partition(),
            source.offset(),
            System.currentTimeMillis()));
  }

  @Override
  public void close() {
    pg.close();
  }
}
