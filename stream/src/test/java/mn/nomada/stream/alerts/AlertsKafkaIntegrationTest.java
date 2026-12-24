package mn.nomada.stream.alerts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.Random;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import mn.nomada.schemas.alert.v1.AlertRule;
import mn.nomada.schemas.alert.v1.Geofence;
import mn.nomada.schemas.telemetry.v1.DeviceTimeStatus;
import mn.nomada.schemas.telemetry.v1.Position;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.CompactedLoader;
import mn.nomada.stream.TestRecords;
import mn.nomada.stream.Topics;
import mn.nomada.stream.dlq.RecordingDlqWriter;
import mn.nomada.stream.sink.BatchingConsumer;
import mn.nomada.stream.sink.CentrifugoClient;
import mn.nomada.stream.sink.PgTestDb;
import mn.nomada.stream.sink.SinkConsumers;
import org.apache.kafka.clients.admin.Admin;
import org.apache.kafka.clients.admin.NewTopic;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.serialization.ByteArraySerializer;
import org.apache.kafka.common.serialization.StringSerializer;
import org.apache.kafka.streams.KafkaStreams;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.junit.jupiter.api.io.TempDir;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.kafka.KafkaContainer;

/** Жинхэнэ Kafka-тай: дүрмийн ачаалал; {@code -Dalerts.load=true} үед ADR-0019-ийн ачаалал. */
@Testcontainers(disabledWithoutDocker = true)
class AlertsKafkaIntegrationTest {

  private static final String TENANT = TestRecords.TENANT;

  /** Өгөгдөл санах ойд: хөгжүүлэгчийн компьютерын диск гацахад broker унаж, хэмжилт алдагддаг. */
  @Container
  static final KafkaContainer KAFKA =
      new KafkaContainer("apache/kafka:4.2.0")
          .withTmpFs(Map.of("/tmp/kraft-combined-logs", "rw,mode=1777,size=1g"));

  @BeforeAll
  static void topics() throws Exception {
    try (Admin admin = Admin.create(Map.of("bootstrap.servers", KAFKA.getBootstrapServers()))) {
      admin
          .createTopics(
              List.of(
                  new NewTopic(Topics.ALERT_RULES, 2, (short) 1),
                  new NewTopic(Topics.GEOFENCES, 2, (short) 1),
                  new NewTopic(Topics.UNIT_GROUPS, 2, (short) 1),
                  new NewTopic(Topics.UNIT_SENSORS, 2, (short) 1),
                  new NewTopic(Topics.TELEMETRY_CLEAN, 12, (short) 1),
                  new NewTopic(Topics.ALERT_EVENTS, 12, (short) 1)))
          .all()
          .get();
    }
  }

  private static KafkaProducer<String, byte[]> producer() {
    return new KafkaProducer<>(
        Map.of("bootstrap.servers", KAFKA.getBootstrapServers(), "linger.ms", 5),
        new StringSerializer(),
        new ByteArraySerializer());
  }

  private static void put(KafkaProducer<String, byte[]> p, AlertRule rule) {
    var unused =
        p.send(new ProducerRecord<>(Topics.ALERT_RULES, rule.getRuleId(), rule.toByteArray()));
  }

  @Test
  void loadsEverythingBeforeReadyThenFollows() throws Exception {
    String tenant = "77777777-7777-4777-8777-777777777777";
    RuleBook book = new RuleBook();
    assertFalse(book.ready());
    try (KafkaProducer<String, byte[]> p = producer();
        CompactedLoader loader = book.loader(KAFKA.getBootstrapServers())) {
      AlertRule.Builder rule =
          EvaluatorTest.rule(EvaluatorTest.speedSpec(80, 0, 0))
              .setTenantId(tenant)
              .setRuleId("77777777-7777-4777-8777-0000000000e1");
      put(p, rule.build());
      p.flush();
      loader.start();
      assertTrue(loader.await(Duration.ofSeconds(30)));
      assertEquals(1, book.rulesFor(tenant, TestRecords.UNIT).size());
      var unused =
          p.send(new ProducerRecord<>(Topics.ALERT_RULES, rule.getRuleId(), (byte[]) null));
      p.flush();
      long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
      while (!book.rulesFor(tenant, TestRecords.UNIT).isEmpty()) {
        assertTrue(System.nanoTime() < deadline, "tombstone хүрсэнгүй");
        Thread.sleep(50);
      }
    }
  }

  /**
   * 20 000 машин × 10 дүрэм, машин бүр 10 сек тутам (2000 бичлэг/сек), 60 сек. Хоцрол: gateway
   * хүлээн авснаас (server_time) Centrifugo хүсэлт авах хүртэл.
   */
  @Test
  @EnabledIfSystemProperty(named = "alerts.load", matches = "true")
  void load(@TempDir Path state) throws Exception {
    int units = 20_000;
    int perSecond = 2_000;
    int seconds = 60;
    List<Long> latencies = Collections.synchronizedList(new ArrayList<>());
    ObjectMapper json = new ObjectMapper();
    HttpServer http =
        HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    http.createContext(
        "/api/batch",
        exchange -> {
          JsonNode commands = json.readTree(exchange.getRequestBody()).path("commands");
          long now = System.currentTimeMillis();
          for (JsonNode c : commands) {
            latencies.add(
                now
                    - Instant.parse(c.at("/broadcast/data/alert/started_at").asText())
                        .toEpochMilli());
          }
          byte[] body =
              ("{\"replies\":[" + "{},".repeat(commands.size()).replaceAll(",$", "") + "]}")
                  .getBytes(StandardCharsets.UTF_8);
          exchange.sendResponseHeaders(200, body.length);
          exchange.getResponseBody().write(body);
          exchange.close();
        });
    http.start();
    AlertStats stats = new AlertStats(new SimpleMeterRegistry());
    RuleBook book = new RuleBook();
    Random random = new Random(7);
    try (GenericContainer<?> pg = PgTestDb.container();
        KafkaProducer<String, byte[]> p = producer();
        CompactedLoader loader = book.loader(KAFKA.getBootstrapServers())) {
      pg.start();
      PgTestDb.migrate(pg);
      PgTestDb.owner(
          pg,
          """
          INSERT INTO tenants (id, name, unit_limit) VALUES ('%1$s', 'load', 30000);
          INSERT INTO units (id, tenant_id, name)
            SELECT ('22222222-2222-4222-8222-' || lpad(to_hex(i), 12, '0'))::uuid, '%1$s', 'u' || i
              FROM generate_series(0, %2$d) i;
          INSERT INTO roles (id, tenant_id, name)
            VALUES ('a8000000-0000-7000-8000-000000000301', '%1$s', 'r');
          INSERT INTO role_permissions
            VALUES ('%1$s', 'a8000000-0000-7000-8000-000000000301', 'positions.view');
          INSERT INTO users (id, tenant_id, email, display_name, role_id, unit_access)
            SELECT gen_random_uuid(), '%1$s', 'u' || i || '@load.test', 'u',
                   'a8000000-0000-7000-8000-000000000301', 'all' FROM generate_series(1, 20) i;
          INSERT INTO alert_rules (id, tenant_id, name, severity, match, conditions,
                                   min_duration_s, cooldown_s, all_units)
            SELECT ('33333333-3333-4333-8333-' || lpad(to_hex(i), 12, '0'))::uuid, '%1$s',
                   'r' || i, 'warning', 'all', '[{"type":"stopped"}]', 0, 0, true
              FROM generate_series(0, 9) i;
          INSERT INTO alert_rule_versions (tenant_id, rule_id, version, changed_by, rule)
            SELECT tenant_id, id, 1, (SELECT id FROM users LIMIT 1), '{}' FROM alert_rules;
          """
              .formatted(TENANT, units));
      List<String> zones = new ArrayList<>();
      for (int i = 0; i < 400; i++) {
        String id = UUID.randomUUID().toString();
        zones.add(id);
        double lat = 47.7 + random.nextDouble() * 0.5;
        double lon = 106.5 + random.nextDouble();
        StringBuilder ring = new StringBuilder();
        for (int k = 0; k <= 40; k++) {
          double a = 2 * Math.PI * (k % 40) / 40;
          ring.append(k == 0 ? "" : ",")
              .append(
                  String.format(
                      Locale.ROOT,
                      "[%f,%f]",
                      lon + 0.004 * Math.cos(a),
                      lat + 0.003 * Math.sin(a)));
        }
        Geofence g =
            Geofence.newBuilder()
                .setTenantId(TENANT)
                .setGeofenceId(id)
                .setShapeJson(
                    "{\"kind\":\"polygon\",\"geometry\":{\"type\":\"Polygon\",\"coordinates\":[["
                        + ring
                        + "]]}}")
                .build();
        var unused = p.send(new ProducerRecord<>(Topics.GEOFENCES, id, g.toByteArray()));
      }
      for (int i = 0; i < 10; i++) {
        String spec =
            i == 0
                ? "{\"match\":\"all\",\"conditions\":[{\"type\":\"offline\",\"moving_min\":10,"
                    + "\"stopped_min\":1440}],\"schedule\":null,\"min_duration_s\":0,\"cooldown_s\":0}"
                : i < 4
                    ? EvaluatorTest.speedSpec(75 + 5 * i, 0, 60)
                    : "{\"match\":\"all\",\"conditions\":[{\"type\":\"geofence\",\"state\":\""
                        + (i % 2 == 0 ? "inside" : "outside")
                        + "\"},{\"type\":\"speed\",\"over_kmh\":"
                        + (60 + i)
                        + "}],\"schedule\":[{\"days\":[1,2,3,4,5,6,7],\"from\":\"00:00\",\"to\":\"00:00\"}],"
                        + "\"min_duration_s\":0,\"cooldown_s\":60}";
        AlertRule.Builder r =
            EvaluatorTest.rule(spec)
                .setRuleId(String.format("33333333-3333-4333-8333-%012x", i))
                .setName("r" + i);
        if (i >= 4) {
          r.addAllGeofenceIds(zones.subList((i - 4) * 60, (i - 4) * 60 + 100));
        }
        put(p, r.build());
      }
      p.flush();
      loader.start();
      assertTrue(loader.await(Duration.ofSeconds(30)));
      assertEquals(10, book.rulesFor(TENANT, "x").size());

      AlertsCommand command = new AlertsCommand();
      command.bootstrap = KAFKA.getBootstrapServers();
      command.applicationId = "alerts-load";
      command.stateDir = state.toString();
      Properties config = command.config();
      try (RecordingSink sink = new RecordingSink(pg, http, stats);
          KafkaStreams streams =
              new KafkaStreams(AlertTopology.build(book, stats, () -> 0), config)) {
        sink.thread.start();
        streams.start();
        while (streams.state() != KafkaStreams.State.RUNNING) {
          Thread.sleep(100);
        }
        Thread.sleep(3000);
        long start = System.nanoTime();
        int sent = 0;
        for (int tick = 0; tick < seconds * 20; tick++) {
          for (int k = 0; k < perSecond / 20; k++) {
            int u = sent++ % units;
            long now = System.currentTimeMillis();
            String unit = String.format("22222222-2222-4222-8222-%012x", u);
            // 1% нь 80-аас дээш: 10 сек тутам шинэ хурд, ихэнх нь 0–60.
            double speed = random.nextInt(100) == 0 ? 82 + random.nextInt(30) : random.nextInt(60);
            TelemetryRecord r =
                TelemetryRecord.newBuilder()
                    .setTenantId(TENANT)
                    .setUnitId(unit)
                    .setDeviceTime(Evaluator.ts(now))
                    .setServerTime(Evaluator.ts(now))
                    .setDeviceTimeStatus(DeviceTimeStatus.DEVICE_TIME_STATUS_OK)
                    .setQuality(PositionQuality.POSITION_QUALITY_OK)
                    .setPosition(
                        Position.newBuilder()
                            .setLatitude(47.7 + (u % 500) * 0.001)
                            .setLongitude(106.5 + Math.floorDiv(u, 500) * 0.025)
                            .setSpeedKmh(speed))
                    .build();
            var unused =
                p.send(new ProducerRecord<>(Topics.TELEMETRY_CLEAN, unit, r.toByteArray()));
          }
          long due = start + (tick + 1) * TimeUnit.MILLISECONDS.toNanos(50);
          TimeUnit.NANOSECONDS.sleep(Math.max(0, due - System.nanoTime()));
        }
        p.flush();
        double behind = sent - stats.evaluated.count();
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30);
        while (stats.evaluated.count() < sent && System.nanoTime() < deadline) {
          Thread.sleep(50);
        }
        Thread.sleep(2000);
        assertEquals(sent, (long) stats.evaluated.count());
        assertEquals(stats.started.count(), stats.stored.count());
        List<Long> sorted = latencies.stream().sorted().toList();
        String report =
            String.format(
                Locale.ROOT,
                "бичлэг=%d төгсгөлд_хоцорсон=%.0f анхааруулга=%d цонх p50=%d p95=%d p99=%d max=%d мс%n%s",
                sent,
                behind,
                sorted.size(),
                sorted.get(sorted.size() / 2),
                sorted.get(sorted.size() * 95 / 100),
                sorted.get(sorted.size() * 99 / 100),
                sorted.getLast(),
                stats.line());
        Files.writeString(Path.of("build/alerts-load.txt"), report);
        assertTrue(sorted.get(sorted.size() * 99 / 100) < 5000, report);
      }
    } finally {
      http.stop(0);
    }
  }

  /** Sink-ийг өөрийн thread дээр ажиллуулна. */
  private static final class RecordingSink implements AutoCloseable {
    private final AlertSink sink;
    private final BatchingConsumer consumer;
    private final Thread thread;

    RecordingSink(GenericContainer<?> pg, HttpServer http, AlertStats stats) {
      sink =
          new AlertSink(
              PgTestDb.login(pg, "sink_test"),
              new RecordingDlqWriter(),
              new CentrifugoClient(
                  "http://localhost:" + http.getAddress().getPort(), "k", Duration.ofSeconds(3)),
              Duration.ofMinutes(2),
              Clock.systemUTC(),
              stats);
      consumer =
          new BatchingConsumer(
              "alerts",
              new SinkConsumers(KAFKA.getBootstrapServers()).group("alerts-load-sink", 500),
              Topics.ALERT_EVENTS,
              500,
              Duration.ofMillis(100),
              sink);
      thread = Thread.ofPlatform().unstarted(consumer);
    }

    @Override
    public void close() {
      consumer.stop();
      try {
        thread.join(15_000);
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
      }
      sink.close();
    }
  }
}
