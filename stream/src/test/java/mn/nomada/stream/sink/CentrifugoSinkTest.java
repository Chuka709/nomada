package mn.nomada.stream.sink;

import static mn.nomada.stream.TestRecords.T0;
import static mn.nomada.stream.TestRecords.TENANT;
import static mn.nomada.stream.TestRecords.at;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.Stats;
import mn.nomada.stream.TestRecords;
import mn.nomada.stream.groups.TestUnitGroups;
import mn.nomada.stream.groups.UnitGroups;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Centrifugo-гийн HTTP API-г дуурайсан сервертэй: бүлэглэлт, шүүлт, алдааны зан төлөв. */
class CentrifugoSinkTest {

  private static final ObjectMapper JSON = new ObjectMapper();
  private static final String OTHER_TENANT = "33333333-3333-4333-8333-333333333333";

  /** T0 + 10 сек: тестийн бичлэгүүд (server_time ≈ T0 + n сек) «шинэ». */
  private static final Clock CLOCK = Clock.fixed(T0.plusSeconds(10), ZoneOffset.UTC);

  private HttpServer server;
  private final List<JsonNode> bodies = new CopyOnWriteArrayList<>();
  private final List<String> keys = new CopyOnWriteArrayList<>();
  private volatile int status = 200;

  /** Хариуны {@code replies}; {@code null} бол команд бүрд амжилттай. */
  private volatile @Nullable String replies;

  @BeforeEach
  void setUp() throws IOException {
    server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    server.createContext(
        "/api/batch",
        exchange -> {
          JsonNode body = JSON.readTree(exchange.getRequestBody().readAllBytes());
          bodies.add(body);
          keys.add(exchange.getRequestHeaders().getFirst("X-API-Key"));
          String reply = replies;
          if (reply == null) {
            StringBuilder ok = new StringBuilder("{\"replies\":[");
            for (int i = 0; i < body.path("commands").size(); i++) {
              ok.append(i == 0 ? "" : ",").append("{\"publish\":{\"offset\":1}}");
            }
            reply = ok.append("]}").toString();
          }
          byte[] bytes = (status == 200 ? reply : "boom").getBytes(StandardCharsets.UTF_8);
          exchange.sendResponseHeaders(status, bytes.length);
          exchange.getResponseBody().write(bytes);
          exchange.close();
        });
    server.start();
  }

  @AfterEach
  void tearDown() {
    server.stop(0);
  }

  private CentrifugoSink sink(Stats stats) {
    return new CentrifugoSink(
        "http://" + server.getAddress().getHostString() + ":" + server.getAddress().getPort() + "/",
        "test-key",
        Duration.ofSeconds(5),
        Duration.ofSeconds(30),
        CLOCK,
        stats);
  }

  private static TelemetryRecord.Builder ok(long seconds) {
    return at(seconds).setQuality(PositionQuality.POSITION_QUALITY_OK);
  }

  private static List<ConsumerRecord<String, byte[]>> batch(List<TelemetryRecord> records) {
    List<ConsumerRecord<String, byte[]>> batch = new ArrayList<>();
    for (int i = 0; i < records.size(); i++) {
      TelemetryRecord r = records.get(i);
      batch.add(new ConsumerRecord<>("telemetry.clean", 0, i, r.getUnitId(), r.toByteArray()));
    }
    return batch;
  }

  @Test
  void publishesNewestOkPositionPerUnitToTenantChannel() throws Exception {
    String unit2 = "44444444-4444-4444-8444-444444444444";
    List<TelemetryRecord> records =
        List.of(
            ok(3).build(),
            ok(1).build(), // хар хайрцгийн хуучин цэг — 3 дарагдахгүй
            ok(2).setUnitId(unit2).build(),
            at(4).setQuality(PositionQuality.POSITION_QUALITY_JUMP).build(), // OK биш
            ok(5).setTenantId(OTHER_TENANT).build(),
            ok(6).setTenantId("not-a-uuid").build());
    Stats stats = new Stats();
    sink(stats).handle(batch(records));

    assertEquals(1, bodies.size(), "бүх tenant нэг HTTP дуудлагаар");
    assertEquals("test-key", keys.get(0));
    JsonNode commands = bodies.get(0).path("commands");
    assertEquals(2, commands.size());
    JsonNode first = commands.get(0).path("publish");
    assertEquals("units:" + TENANT, first.path("channel").asText());
    JsonNode positions = first.path("data").path("positions");
    assertEquals(2, positions.size());
    assertEquals(TestRecords.UNIT, positions.get(0).path("unit_id").asText());
    assertEquals(T0.plusSeconds(3).toString(), positions.get(0).path("device_time").asText());
    assertEquals(unit2, positions.get(1).path("unit_id").asText());
    assertEquals(47.9184, positions.get(0).path("lat").asDouble(), 1e-9);
    assertEquals("units:" + OTHER_TENANT, commands.get(1).path("publish").path("channel").asText());

    assertEquals(3, stats.rtPositions.sum());
    assertEquals(2, stats.rtMessages.sum());
    assertEquals(0, stats.rtErrors.sum());
  }

  @Test
  void sendsUnitsWithoutFixSeparately() throws Exception {
    String unit2 = "44444444-4444-4444-8444-444444444444";
    TelemetryRecord.Builder lost =
        at(4).setUnitId(unit2).setQuality(PositionQuality.POSITION_QUALITY_NO_FIX);
    Stats stats = new Stats();
    sink(stats)
        .handle(
            batch(
                List.of(
                    ok(3).build(),
                    lost.build(),
                    at(5)
                        .setUnitId(unit2)
                        .setQuality(PositionQuality.POSITION_QUALITY_OUT_OF_RANGE)
                        .build(),
                    at(6)
                        .setUnitId(unit2)
                        .setQuality(PositionQuality.POSITION_QUALITY_NO_POSITION)
                        .build())));

    JsonNode commands = bodies.get(0).path("commands");
    assertEquals(2, commands.size());
    JsonNode publish = commands.get(1).path("publish");
    assertEquals("units:" + TENANT, publish.path("channel").asText());
    // Хуучин веб `positions`-ийг л уншина: байх ёстой, хоосон.
    assertEquals(0, publish.path("data").path("positions").size());
    assertTrue(publish.path("data").path("positions").isArray());
    JsonNode noFix = publish.path("data").path("no_fix");
    assertEquals(1, noFix.size());
    assertEquals(unit2, noFix.get(0).path("unit_id").asText());
    assertEquals(T0.plusSeconds(5).toString(), noFix.get(0).path("device_time").asText());
    assertFalse(noFix.get(0).has("lat"));
    assertEquals(1, stats.rtPositions.sum());
  }

  @Test
  void skipsPositionsOlderThanMaxAge() throws Exception {
    Stats stats = new Stats();
    // server_time = T0 − 40 сек + 0.3 — 30 сек-ийн хязгаараас хуучин (сэргэсний дараах хуримтлал).
    sink(stats).handle(batch(List.of(ok(-40).build())));
    assertTrue(bodies.isEmpty(), "хуучин цэгийг илгээхгүй");
    assertEquals(1, stats.rtOld.sum());
  }

  @Test
  void splitsLargeTenantIntoSeveralMessages() throws Exception {
    List<TelemetryRecord> records = new ArrayList<>();
    for (int i = 0; i < CentrifugoSink.MAX_PER_MESSAGE + 1; i++) {
      records.add(ok(1).setUnitId(String.format("%08d-0000-4000-8000-000000000000", i)).build());
    }
    Stats stats = new Stats();
    sink(stats).handle(batch(records));
    JsonNode commands = bodies.get(0).path("commands");
    assertEquals(2, commands.size());
    assertEquals(
        CentrifugoSink.MAX_PER_MESSAGE,
        commands.get(0).path("publish").path("data").path("positions").size());
    assertEquals(1, commands.get(1).path("publish").path("data").path("positions").size());
  }

  @Test
  void httpErrorIsRetriedCommandErrorIsNot() throws Exception {
    Stats stats = new Stats();
    status = 503;
    assertThrows(IOException.class, () -> sink(stats).handle(batch(List.of(ok(1).build()))));
    assertEquals(0, stats.rtPositions.sum());

    status = 200;
    replies = "{\"replies\":[{\"error\":{\"code\":102,\"message\":\"unknown channel\"}}]}";
    sink(stats).handle(batch(List.of(ok(1).build()))); // шидэхгүй — partition түгжигдэхгүй
    assertEquals(1, stats.rtErrors.sum());
    assertEquals(0, stats.rtMessages.sum());
    assertEquals(0, stats.rtPositions.sum()); // татгалзсан команд тоологдохгүй

    // Дээд түвшний алдаа / reply-ийн тоо таарахгүй — бүх багцыг дахин.
    replies = "{\"error\":{\"code\":100,\"message\":\"internal server error\"}}";
    assertThrows(IOException.class, () -> sink(stats).handle(batch(List.of(ok(1).build()))));
    replies = "{\"replies\":[]}";
    assertThrows(IOException.class, () -> sink(stats).handle(batch(List.of(ok(1).build()))));
    assertEquals(0, stats.rtPositions.sum());
  }

  private CentrifugoSink sink(Stats stats, UnitGroups groups) {
    return new CentrifugoSink(
        "http://" + server.getAddress().getHostString() + ":" + server.getAddress().getPort(),
        "test-key",
        Duration.ofSeconds(5),
        Duration.ofSeconds(30),
        CLOCK,
        stats,
        groups);
  }

  private static final String G1 = "cccccccc-0000-4000-8000-000000000001";
  private static final String G0 = "cccccccc-0000-4000-8000-000000000000";

  @Test
  void publishesToEveryGroupAndAncestorChannel() throws Exception {
    String unit2 = "44444444-4444-4444-8444-444444444444";
    Stats stats = new Stats();
    UnitGroups groups = TestUnitGroups.ready(TENANT, TestRecords.UNIT, List.of(G1, G0));
    sink(stats, groups)
        .handle(
            batch(
                List.of(
                    ok(1).build(),
                    ok(2).setUnitId(unit2).build(), // бүлэггүй
                    ok(3).setTenantId(OTHER_TENANT).build()))); // ижил unit, өөр tenant
    JsonNode commands = bodies.get(0).path("commands");
    List<String> channels = new ArrayList<>();
    commands.forEach(c -> channels.add(c.path("publish").path("channel").asText()));
    assertEquals(
        List.of(
            "units:" + TENANT,
            "units:" + OTHER_TENANT,
            "groups:" + TENANT + ":" + G1,
            "groups:" + TENANT + ":" + G0),
        channels,
        "өөр tenant-ийн байршил бүлгийн сувагт орохгүй");
    JsonNode g1 = commands.get(2).path("publish").path("data").path("positions");
    assertEquals(1, g1.size(), "бүлэгт зөвхөн гишүүн машин");
    assertEquals(TestRecords.UNIT, g1.get(0).path("unit_id").asText());
    assertEquals(3, stats.rtPositions.sum(), "бүлгийн хуулбар давхар тоологдохгүй");
    assertEquals(4, stats.rtMessages.sum());
    assertEquals(2, stats.rtGroupMessages.sum());
    assertEquals(1, groups.tenantMismatch.sum());
  }

  @Test
  void groupChannelsAreSkippedUntilMembershipIsLoaded() throws Exception {
    Stats stats = new Stats();
    sink(stats, TestUnitGroups.notReady()).handle(batch(List.of(ok(1).build())));
    JsonNode commands = bodies.get(0).path("commands");
    assertEquals(1, commands.size(), "зөвхөн tenant-ийн суваг (fail-closed)");
    assertEquals("units:" + TENANT, commands.get(0).path("publish").path("channel").asText());
    assertEquals(1, stats.rtGroupsNotReady.sum());
  }

  @Test
  void groupChannelName() {
    assertEquals(
        "groups:" + TENANT + ":" + G1,
        CentrifugoSink.groupChannel(
            TENANT.toUpperCase(java.util.Locale.ROOT), G1.toUpperCase(java.util.Locale.ROOT)));
  }

  @Test
  void tenantValidation() {
    assertEquals(
        "units:" + TENANT.toLowerCase(java.util.Locale.ROOT),
        CentrifugoSink.channel(TENANT.toUpperCase(java.util.Locale.ROOT)));
    assertTrue(CentrifugoSink.validTenant(TENANT));
    assertFalse(CentrifugoSink.validTenant(""));
    assertFalse(CentrifugoSink.validTenant("1-1-1-1-1"));
    assertFalse(CentrifugoSink.validTenant(TENANT.replace('1', 'x')));
  }
}
