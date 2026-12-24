package mn.nomada.stream.alerts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import mn.nomada.schemas.alert.v1.AlertEvent;
import mn.nomada.schemas.alert.v1.AlertSensor;
import mn.nomada.stream.Topics;
import mn.nomada.stream.dlq.RecordingDlqWriter;
import mn.nomada.stream.sink.CentrifugoClient;
import mn.nomada.stream.sink.PgSession;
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
 * Жинхэнэ PostgreSQL + бүх migration, хуурамч Centrifugo: хадгалалт, давталт, цонхны хүлээн авагч,
 * Centrifugo унасан үе.
 */
@Testcontainers(disabledWithoutDocker = true)
class AlertSinkIntegrationTest {

  private static final String TENANT = "a8000000-0000-7000-8000-000000000001";
  private static final String UNIT = "a8000000-0000-7000-8000-000000000101";
  private static final String RULE = "a8000000-0000-7000-8000-0000000000e1";
  private static final String USER = "a8000000-0000-7000-8000-000000000401";
  private static final ObjectMapper JSON = new ObjectMapper();

  @Container static final GenericContainer<?> PG = PgTestDb.container();

  private final RecordingDlqWriter dlq = new RecordingDlqWriter();
  private final AlertStats stats = new AlertStats(new SimpleMeterRegistry());
  private final List<JsonNode> published = new CopyOnWriteArrayList<>();
  private volatile int status = 200;
  private HttpServer centrifugo;
  private AlertSink sink;
  private long offset;

  private static void owner(String sql) throws SQLException {
    PgTestDb.owner(PG, sql);
  }

  private static String one(String sql) throws SQLException {
    return PgTestDb.one(PG, sql);
  }

  @BeforeAll
  static void migrate() throws Exception {
    PgTestDb.migrate(PG);
    owner(
        """
        INSERT INTO tenants (id, name, unit_limit) VALUES ('%1$s', 'alerts', 5);
        INSERT INTO units (id, tenant_id, name) VALUES ('%2$s', '%1$s', 'Ачааны 12');
        INSERT INTO roles (id, tenant_id, name) VALUES
          ('a8000000-0000-7000-8000-000000000301', '%1$s', 'r');
        INSERT INTO role_permissions VALUES
          ('%1$s', 'a8000000-0000-7000-8000-000000000301', 'positions.view');
        INSERT INTO users (id, tenant_id, email, display_name, role_id, unit_access) VALUES
          ('%3$s', '%1$s', 'a@alerts.test', 'a', 'a8000000-0000-7000-8000-000000000301', 'all'),
          ('a8000000-0000-7000-8000-000000000402', '%1$s', 'b@alerts.test', 'b',
           'a8000000-0000-7000-8000-000000000301', 'groups');
        INSERT INTO alert_rules (id, tenant_id, name, severity, match, conditions, min_duration_s,
                                 cooldown_s, all_units)
          VALUES ('%4$s', '%1$s', 'Хурд', 'critical', 'all', '[{"type":"stopped"}]', 0, 0, true);
        INSERT INTO alert_rule_versions (tenant_id, rule_id, version, changed_by, rule)
          VALUES ('%1$s', '%4$s', 1, '%3$s', '{}');
        """
            .formatted(TENANT, UNIT, USER, RULE));
  }

  @BeforeEach
  void start() throws Exception {
    owner("DELETE FROM alerts");
    centrifugo = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    centrifugo.createContext(
        "/api/batch",
        exchange -> {
          JsonNode commands = JSON.readTree(exchange.getRequestBody()).path("commands");
          commands.forEach(published::add);
          byte[] body =
              ("{\"replies\":[" + "{},".repeat(commands.size()).replaceAll(",$", "") + "]}")
                  .getBytes(StandardCharsets.UTF_8);
          exchange.sendResponseHeaders(status, body.length);
          exchange.getResponseBody().write(body);
          exchange.close();
        });
    centrifugo.start();
    sink = sink(PgTestDb.login(PG, "sink_test"));
  }

  private AlertSink sink(PgSession.ConnectionFactory connections) {
    return new AlertSink(
        connections,
        dlq,
        new CentrifugoClient(
            "http://localhost:" + centrifugo.getAddress().getPort(), "k", Duration.ofSeconds(2)),
        Duration.ofMinutes(2),
        Clock.systemUTC(),
        stats);
  }

  @AfterEach
  void stop() {
    sink.close();
    centrifugo.stop(0);
  }

  private static AlertEvent.Builder event(Instant started) {
    long t = started.toEpochMilli();
    return AlertEvent.newBuilder()
        .setTenantId(TENANT)
        .setAlertId(Evaluator.alertId(UUID.fromString(RULE), UNIT, t))
        .setRuleId(RULE)
        .setRuleVersion(1)
        .setRuleName("Хурд")
        .setSeverity("critical")
        .setUnitId(UNIT)
        .setStartedAt(Evaluator.ts(t))
        .setFiredAt(Evaluator.ts(t))
        .setServerTime(Evaluator.ts(t))
        .setLatitude(47.9)
        .setLongitude(106.9);
  }

  private void handle(AlertEvent.Builder... events) throws Exception {
    List<ConsumerRecord<String, byte[]>> batch = new ArrayList<>();
    for (AlertEvent.Builder e : events) {
      batch.add(
          new ConsumerRecord<>(Topics.ALERT_EVENTS, 0, offset++, UNIT, e.build().toByteArray()));
    }
    sink.handle(batch);
  }

  @Test
  void sensorValueIsStoredShownAndUpdatedWhenItEnds() throws Exception {
    Instant started = Instant.now().minusSeconds(90);
    AlertSensor low =
        AlertSensor.newBuilder()
            .setName("Хүчдэл")
            .setKind("voltage")
            .setUnit("В")
            .setOp("below")
            .setLimit(22)
            .setValue(21.4)
            .build();
    AlertEvent.Builder open = event(started).clearEndedAt().addSensors(low);
    handle(open);
    JsonNode shown = published.getFirst().at("/broadcast/data/alert/sensors/0");
    assertEquals("Хүчдэл", shown.path("name").asText());
    assertEquals(21.4, shown.path("value").asDouble());
    handle(
        event(started)
            .setEndedAt(Evaluator.ts(started.plusSeconds(60).toEpochMilli()))
            .clearSensors()
            .addSensors(low.toBuilder().setValue(19.8)));
    handle(open);
    assertEquals("19.8", one("SELECT sensors->0->>'value' FROM alerts"));
  }

  @Test
  void popupCarriesTheRulesOwnText() throws Exception {
    owner("UPDATE alert_rules SET message = '{unit}: {speed} км/ц, {place}'");
    try {
      handle(event(Instant.now()).setMaxSpeedKmh(96.4));
    } finally {
      owner("UPDATE alert_rules SET message = NULL");
    }
    handle(event(Instant.now().plusMillis(5)));
    assertEquals(
        "Ачааны 12: 96 км/ц, тэмдэглээгүй газар",
        published.get(0).at("/broadcast/data/alert/message").asText());
    assertTrue(published.get(1).at("/broadcast/data/alert/message").isNull());
  }

  @Test
  void storesOnceAndNotifiesOnlyPeopleWhoSeeTheUnit() throws Exception {
    Instant now = Instant.now();
    handle(event(now));
    handle(event(now)); // Kafka дахин өгсөн
    handle(event(now).setEndedAt(Evaluator.ts(now.toEpochMilli() + 60_000)).setMaxSpeedKmh(96.5));
    assertEquals("1", one("SELECT count(*) FROM alerts"));
    assertEquals(
        "00:01:00|96.5", one("SELECT (ended_at - started_at) || '|' || max_speed_kmh FROM alerts"));
    assertEquals(1, published.size());
    JsonNode b = published.getFirst().path("broadcast");
    assertEquals("[\"alerts:" + TENANT + ":" + USER + "\"]", b.path("channels").toString());
    assertEquals("Ачааны 12", b.at("/data/alert/unit_name").asText());
    assertEquals("critical", b.at("/data/alert/severity").asText());
  }

  @Test
  void lateOrStaleAlertsGoOnlyToTheCentre() throws Exception {
    Instant now = Instant.now();
    handle(event(now).setLate(true), event(now.minusSeconds(600)));
    assertEquals("2", one("SELECT count(*) FROM alerts"));
    assertEquals("1", one("SELECT count(*) FROM alerts WHERE late"));
    assertEquals(0, published.size());
  }

  @Test
  void sosWithoutLocationIsStored() throws Exception {
    handle(event(Instant.now()).clearLatitude().clearLongitude());
    assertEquals(
        "1", one("SELECT count(*) FROM alerts WHERE latitude IS NULL AND longitude IS NULL"));
    assertEquals(1, published.size());
  }

  @Test
  void deletedUnitGetsNoNewAlertsButOpenOnesEnd() throws Exception {
    Instant now = Instant.now();
    handle(event(now));
    owner("UPDATE units SET status = 'deleted', deleted_at = now() WHERE id = '" + UNIT + "'");
    try {
      handle(
          event(now.plusSeconds(1)), event(now).setEndedAt(Evaluator.ts(now.toEpochMilli() + 9)));
      assertEquals("1", one("SELECT count(*) FROM alerts"));
      assertEquals("1", one("SELECT count(*) FROM alerts WHERE ended_at IS NOT NULL"));
      assertTrue(dlq.written.isEmpty());
    } finally {
      owner("UPDATE units SET status = 'active', deleted_at = NULL WHERE id = '" + UNIT + "'");
    }
  }

  @Test
  void popupFailureDoesNotBlockStorage() throws Exception {
    status = 500;
    handle(event(Instant.now()));
    assertEquals("1", one("SELECT count(*) FROM alerts"));
    assertEquals(1, stats.popupErrors.count());
  }

  @Test
  void badRowsGoToDlqOthersAreStored() throws Exception {
    Instant now = Instant.now();
    handle(
        event(now).setRuleVersion(9), // ийм хувилбар алга
        event(now.plusMillis(1)).setUnitId("x"),
        event(now.plusMillis(2)));
    assertEquals("1", one("SELECT count(*) FROM alerts"));
    assertEquals(2, dlq.written.size());
  }

  @Test
  void databaseOutageKeepsTheBatch() {
    try (AlertSink broken =
        sink(() -> {
          throw new SQLException("унасан", "08001");
        })) {
      byte[] value = event(Instant.now()).build().toByteArray();
      assertThrows(
          SQLException.class,
          () ->
              broken.handle(List.of(new ConsumerRecord<>(Topics.ALERT_EVENTS, 0, 0, UNIT, value))));
    }
    assertTrue(dlq.written.isEmpty());
  }
}
