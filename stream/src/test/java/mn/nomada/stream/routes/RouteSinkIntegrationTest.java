package mn.nomada.stream.routes;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.google.protobuf.Timestamp;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import mn.nomada.schemas.route.v1.RouteEvent;
import mn.nomada.schemas.route.v1.RouteStops;
import mn.nomada.stream.Topics;
import mn.nomada.stream.dlq.RecordingDlqWriter;
import mn.nomada.stream.sink.PgTestDb;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * Жинхэнэ PostgreSQL + бүх migration: сангийн кодолсон {@code route.stops}-ийг уншиж, үйл явдлыг
 * хадгалах, давтах, DLQ.
 */
@Testcontainers(disabledWithoutDocker = true)
class RouteSinkIntegrationTest {

  private static final String TENANT = "a9000000-0000-7000-8000-000000000001";
  private static final String UNIT = "a9000000-0000-7000-8000-000000000101";
  private static final String ROUTE = "a9000000-0000-7000-8000-000000000201";
  private static final String STOP = "a9000000-0000-7000-8000-000000000301";
  private static final Instant T = Instant.parse("2026-12-23T03:00:00Z");

  @Container static final GenericContainer<?> PG = PgTestDb.container();

  private final RecordingDlqWriter dlq = new RecordingDlqWriter();
  private final RouteStats stats = new RouteStats(new SimpleMeterRegistry());
  private RouteSink sink;
  private long offset;

  @BeforeAll
  static void migrate() throws Exception {
    PgTestDb.migrate(PG);
    PgTestDb.owner(
        PG,
        """
        INSERT INTO tenants (id, name, unit_limit) VALUES ('%1$s', 'routes', 5);
        INSERT INTO units (id, tenant_id, name) VALUES ('%2$s', '%1$s', 'Ачааны 12');
        INSERT INTO routes (id, tenant_id, unit_id, service_date, start_at, started_at, tracking)
          VALUES ('%3$s', '%1$s', '%2$s', '2026-12-23', '2026-12-23T02:00Z', '2026-12-23T02:30Z', true);
        INSERT INTO route_stops (id, tenant_id, route_id, position, address, location, radius_m)
          VALUES ('%4$s', '%1$s', '%3$s', 1, 'x', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326), 150);
        """
            .formatted(TENANT, UNIT, ROUTE, STOP));
  }

  @BeforeEach
  void open() throws SQLException {
    PgTestDb.owner(
        PG,
        "UPDATE route_stops SET arrived_at = NULL, arrived_source = NULL, departed_at = NULL,"
            + " departed_source = NULL");
    sink = new RouteSink(PgTestDb.login(PG, "route_test"), dlq, stats);
  }

  @AfterEach
  void close() {
    sink.close();
  }

  private ConsumerRecord<String, byte[]> record(byte[] value) {
    return new ConsumerRecord<>(Topics.ROUTE_EVENTS, 0, offset++, UNIT, value);
  }

  private static RouteEvent.Builder event(RouteEvent.Type type, long seconds) {
    return RouteEvent.newBuilder()
        .setTenantId(TENANT)
        .setRouteId(ROUTE)
        .setStopId(STOP)
        .setUnitId(UNIT)
        .setType(type)
        .setOccurredAt(Timestamp.newBuilder().setSeconds(T.plusSeconds(seconds).getEpochSecond()))
        .setServerTime(Timestamp.newBuilder().setSeconds(T.getEpochSecond()));
  }

  private static String stored() throws SQLException {
    return PgTestDb.one(
        PG,
        "SELECT concat_ws(' ', extract(epoch FROM arrived_at)::bigint - "
            + T.getEpochSecond()
            + ", arrived_source, extract(epoch FROM departed_at)::bigint - "
            + T.getEpochSecond()
            + ") FROM route_stops");
  }

  @Test
  void databaseMessageIsReadable() throws Exception {
    String hex =
        PgTestDb.one(
            PG,
            "SELECT encode(payload, 'hex') FROM outbox WHERE topic = 'route.stops' AND message_key = '"
                + ROUTE
                + "' ORDER BY id DESC LIMIT 1");
    byte[] value = java.util.HexFormat.of().parseHex(hex);
    assertEquals(UNIT, RouteStops.parseFrom(value).getUnitId());
    RouteBook book = new RouteBook();
    RouteBook.Copy copy = book.new Copy();
    copy.apply(Topics.ROUTE_STOPS, ROUTE, value);
    copy.install();
    RouteBook.Route route = book.routesFor(TENANT, UNIT).get(0);
    assertEquals(Instant.parse("2026-12-23T02:00:00Z").toEpochMilli(), route.fromMs());
    RouteBook.Stop stop = route.stops().get(0);
    assertEquals(STOP, stop.id().toString());
    assertEquals(47.9, stop.lat(), 1e-9);
    assertEquals(106.9, stop.lon(), 1e-9);
    assertEquals(150, stop.radiusM());
  }

  @Test
  void storesOnceAndCountsRepeats() throws Exception {
    List<ConsumerRecord<String, byte[]>> batch =
        List.of(
            record(event(RouteEvent.Type.TYPE_ARRIVED, 0).build().toByteArray()),
            record(event(RouteEvent.Type.TYPE_DEPARTED, 600).build().toByteArray()));
    sink.handle(batch);
    sink.handle(batch);
    assertEquals("0 gps 600", stored());
    assertEquals(2, stats.stored.count());
    assertEquals(2, stats.stale.count());
  }

  @Test
  void badRowsGoToDlqAndRestIsStored() throws Exception {
    sink.handle(
        List.of(
            record("буруу".getBytes(StandardCharsets.UTF_8)),
            record(event(RouteEvent.Type.TYPE_UNSPECIFIED, 0).build().toByteArray()),
            record(event(RouteEvent.Type.TYPE_ARRIVED, 0).setStopId("x").build().toByteArray()),
            record(event(RouteEvent.Type.TYPE_ARRIVED, 5).build().toByteArray())));
    assertEquals("5 gps", stored());
    assertEquals(3, stats.rejected.count());
  }

  @Test
  void databaseFailureKeepsBatch() {
    sink.close();
    sink =
        new RouteSink(
            () -> {
              throw new SQLException("унасан", "08006");
            },
            dlq,
            stats);
    assertThrows(
        SQLException.class,
        () ->
            sink.handle(
                List.of(record(event(RouteEvent.Type.TYPE_ARRIVED, 0).build().toByteArray()))));
    assertEquals(0, stats.rejected.count());
  }
}
