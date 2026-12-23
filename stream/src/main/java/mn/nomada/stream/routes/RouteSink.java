package mn.nomada.stream.routes;

import com.google.protobuf.InvalidProtocolBufferException;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Savepoint;
import java.time.Duration;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import mn.nomada.schemas.route.v1.RouteEvent;
import mn.nomada.stream.Records;
import mn.nomada.stream.Topics;
import mn.nomada.stream.dlq.Dlq;
import mn.nomada.stream.dlq.DlqWriter;
import mn.nomada.stream.sink.BatchingConsumer;
import mn.nomada.stream.sink.PgSession;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * {@code route.events} → PostgreSQL {@code route_stops}. Функц давтагдсан үйл явдлыг үл тооно тул
 * багцыг дахин оролдоно; утгын алдаатай мөр {@code stream.dlq}-д.
 */
public final class RouteSink implements BatchingConsumer.Handler, AutoCloseable {

  private static final Logger LOG = LoggerFactory.getLogger(RouteSink.class);
  private static final String APPLY_SQL = "SELECT app.apply_route_event(?, ?, ?, ?, ?)";
  private static final int QUERY_TIMEOUT_SECONDS = 15;

  private final PgSession pg;
  private final DlqWriter dlq;
  private final RouteStats stats;

  public RouteSink(PgSession.ConnectionFactory connections, DlqWriter dlq, RouteStats stats) {
    this.pg = new PgSession(connections);
    this.dlq = dlq;
    this.stats = stats;
  }

  private record Row(
      ConsumerRecord<String, byte[]> source,
      RouteEvent event,
      UUID tenant,
      UUID route,
      UUID stop,
      String type) {}

  @Override
  public void handle(List<ConsumerRecord<String, byte[]>> batch) throws Exception {
    List<Row> rows = new ArrayList<>(batch.size());
    List<ProducerRecord<String, byte[]>> dead = new ArrayList<>();
    for (ConsumerRecord<String, byte[]> record : batch) {
      if (record.value() == null) {
        continue;
      }
      try {
        RouteEvent e = RouteEvent.parseFrom(record.value());
        String type =
            switch (e.getType()) {
              case TYPE_ARRIVED -> "arrived";
              case TYPE_DEPARTED -> "departed";
              default -> null;
            };
        if (type == null || !e.hasOccurredAt()) {
          dead.add(toDlq(record, Dlq.Reason.INVALID, "type, occurred_at"));
          continue;
        }
        rows.add(
            new Row(
                record,
                e,
                UUID.fromString(e.getTenantId()),
                UUID.fromString(e.getRouteId()),
                UUID.fromString(e.getStopId()),
                type));
      } catch (InvalidProtocolBufferException e) {
        dead.add(toDlq(record, Dlq.Reason.PROTOBUF, String.valueOf(e.getMessage())));
      } catch (IllegalArgumentException e) {
        dead.add(toDlq(record, Dlq.Reason.INVALID_ID, String.valueOf(e.getMessage())));
      }
    }
    if (!rows.isEmpty()) {
      store(rows, dead);
    }
    // Offset commit-оос өмнө: DLQ бичигдэхгүй бол бүх багцыг дахин.
    if (!dead.isEmpty()) {
      dlq.write(dead);
      stats.rejected.increment(dead.size());
      LOG.warn("routes: {} мөр алгасаж stream.dlq-д бичлээ", dead.size());
    }
  }

  private void store(List<Row> rows, List<ProducerRecord<String, byte[]>> dead)
      throws SQLException {
    List<ProducerRecord<String, byte[]>> rejected = new ArrayList<>();
    List<Row> applied = new ArrayList<>();
    int stale = 0;
    try {
      Connection c = pg.get();
      try (PreparedStatement ps = c.prepareStatement(APPLY_SQL)) {
        ps.setQueryTimeout(QUERY_TIMEOUT_SECONDS);
        for (Row row : rows) {
          Savepoint sp = c.setSavepoint();
          try {
            ps.setObject(1, row.tenant());
            ps.setObject(2, row.route());
            ps.setObject(3, row.stop());
            ps.setString(4, row.type());
            ps.setObject(5, Records.instant(row.event().getOccurredAt()).atOffset(ZoneOffset.UTC));
            try (ResultSet rs = ps.executeQuery()) {
              rs.next();
              if ("applied".equals(rs.getString(1))) {
                applied.add(row);
              } else {
                stale++;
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
    stats.stored.increment(applied.size());
    stats.stale.increment(stale);
    long now = System.currentTimeMillis();
    for (Row row : applied) {
      long ms = now - Records.instant(row.event().getServerTime()).toEpochMilli();
      stats.latency.record(Duration.ofMillis(Math.max(0, ms)));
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
            Dlq.Stage.ROUTES,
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
