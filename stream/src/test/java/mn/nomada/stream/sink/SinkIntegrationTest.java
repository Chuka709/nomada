package mn.nomada.stream.sink;

import static mn.nomada.stream.TestRecords.at;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.google.protobuf.ByteString;
import io.valkey.DefaultJedisClientConfig;
import io.valkey.HostAndPort;
import io.valkey.JedisPooled;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import mn.nomada.schemas.telemetry.v1.DeviceTimeStatus;
import mn.nomada.schemas.telemetry.v1.ParamValue;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.Stats;
import mn.nomada.stream.TestRecords;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * Жинхэнэ ClickHouse (db/clickhouse/migrations бүгд) ба Valkey-тэй. Image нь
 * infra/local/compose.yaml-тай ижил хувилбар.
 */
@Testcontainers(disabledWithoutDocker = true)
class SinkIntegrationTest {

  private static final String CH_PASSWORD = "test_only";

  @Container
  static final GenericContainer<?> CLICKHOUSE =
      new GenericContainer<>("clickhouse/clickhouse-server:25.8.33.6")
          .withEnv("CLICKHOUSE_USER", "gps")
          .withEnv("CLICKHOUSE_PASSWORD", CH_PASSWORD)
          .withEnv("CLICKHOUSE_DB", "gps")
          .withExposedPorts(8123)
          .waitingFor(Wait.forHttp("/ping").forPort(8123).forStatusCode(200))
          .withStartupTimeout(Duration.ofMinutes(3));

  @Container
  static final GenericContainer<?> VALKEY =
      new GenericContainer<>("valkey/valkey:8.1.12").withExposedPorts(6379);

  private static final HttpClient HTTP =
      HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
  private static final ObjectMapper JSON = new ObjectMapper();

  private static String chUrl() {
    return "http://" + CLICKHOUSE.getHost() + ":" + CLICKHOUSE.getMappedPort(8123);
  }

  private static String query(String sql) throws IOException, InterruptedException {
    HttpRequest request =
        HttpRequest.newBuilder(
                URI.create(
                    chUrl()
                        + "/?database=gps&query="
                        + URLEncoder.encode(sql, StandardCharsets.UTF_8)))
            .timeout(Duration.ofSeconds(30))
            .header("X-ClickHouse-User", "gps")
            .header("X-ClickHouse-Key", CH_PASSWORD)
            .POST(HttpRequest.BodyPublishers.noBody())
            .build();
    HttpResponse<String> response = HTTP.send(request, HttpResponse.BodyHandlers.ofString());
    if (response.statusCode() != 200) {
      throw new IOException(sql + " → " + response.body());
    }
    return response.body();
  }

  @BeforeAll
  static void migrate() throws Exception {
    Path dir = Path.of("../db/clickhouse/migrations");
    List<Path> files;
    try (Stream<Path> s = Files.list(dir)) {
      files = s.filter(p -> p.toString().endsWith(".sql")).sorted().toList();
    }
    for (Path file : files) {
      String text = Files.readString(file);
      int up = text.indexOf("-- migrate:up");
      int down = text.indexOf("-- migrate:down");
      query(text.substring(up + "-- migrate:up".length(), down).trim());
    }
  }

  private static List<ConsumerRecord<String, byte[]>> batch(TelemetryRecord... records) {
    List<ConsumerRecord<String, byte[]>> batch = new ArrayList<>();
    long offset = 0;
    for (TelemetryRecord r : records) {
      batch.add(
          new ConsumerRecord<>("telemetry.clean", 0, offset++, r.getUnitId(), r.toByteArray()));
    }
    return batch;
  }

  @Test
  void clickHouseInsertsAllColumnShapes() throws Exception {
    Stats stats = new Stats();
    ClickHouseSink<TelemetryRecord> sink =
        ClickHouseSink.positions(
            chUrl(),
            "gps",
            "gps",
            CH_PASSWORD,
            Duration.ofSeconds(30),
            stats,
            new mn.nomada.stream.dlq.RecordingDlqWriter());
    TelemetryRecord full =
        at(0)
            .setQuality(PositionQuality.POSITION_QUALITY_OK)
            .setIgnition(true)
            .putParams("adc1", ParamValue.newBuilder().setDoubleValue(12.5).build())
            .putParams("nan", ParamValue.newBuilder().setDoubleValue(Double.NaN).build())
            .putParams("odo", ParamValue.newBuilder().setInt64Value(123_456).build())
            .putParams("big", ParamValue.newBuilder().setUint64Value(-1L).build())
            .putParams("din1", ParamValue.newBuilder().setBoolValue(true).build())
            .putParams("vin", ParamValue.newBuilder().setStringValue("ABC\"'\\").build())
            .putParams(
                "ibutton",
                ParamValue.newBuilder()
                    .setBytesValue(ByteString.copyFrom(new byte[] {1, 2}))
                    .build())
            .build();
    TelemetryRecord future =
        at(10)
            .setDeviceTimeStatus(DeviceTimeStatus.DEVICE_TIME_STATUS_FUTURE)
            .setDeviceTime(TestRecords.ts(TestRecords.T0.plus(Duration.ofDays(400))))
            .setQuality(PositionQuality.POSITION_QUALITY_OK)
            .build();
    TelemetryRecord ioOnly =
        at(20).clearPosition().setQuality(PositionQuality.POSITION_QUALITY_NO_POSITION).build();
    TelemetryRecord badUuid = at(30).setUnitId("not-a-uuid").build();

    // Ижил секундэд өөр агуулгатай бичлэг (alarm г.м.) — устахгүй (ADR-0010).
    TelemetryRecord sameSecond =
        full.toBuilder()
            .setPacketId(java.util.UUID.randomUUID().toString())
            .setIgnition(false)
            .build();
    // Дахин илгээлт: өөр packet_id/trace/чанар, агуулга ижил — нэгтгэгдэнэ.
    TelemetryRecord retransmit =
        full.toBuilder()
            .setPacketId(java.util.UUID.randomUUID().toString())
            .setTraceId("retransmit")
            .setQuality(PositionQuality.POSITION_QUALITY_JUMP)
            .build();

    sink.handle(batch(full, future, ioOnly, badUuid, sameSecond));
    // Дахин оролдлого (at-least-once) — ReplacingMergeTree нэгтгэнэ.
    sink.handle(batch(full, retransmit));

    assertEquals(6, stats.chRows.sum());
    assertEquals(1, stats.chSkipped.sum());
    query("OPTIMIZE TABLE positions FINAL");
    assertEquals("4\n", query("SELECT count() FROM positions"));
    assertEquals(
        "2\n",
        query(
            "SELECT count() FROM positions WHERE device_time = '"
                + ClickHouseRowsTestTime.of(full)
                + "'"));

    JsonNode row =
        JSON.readTree(
            query(
                "SELECT packet_id, quality, ignition, params_float, params_int, params_str,"
                    + " device_time_status FROM positions FINAL WHERE device_time = '"
                    + ClickHouseRowsTestTime.of(full)
                    + "' AND ignition FORMAT JSONEachRow"));
    // full + retransmit нэгтгэгдсэн: сүүлд бичсэн (inserted_at) нь үлдэнэ.
    assertEquals(retransmit.getPacketId(), row.get("packet_id").asText());
    assertEquals("JUMP", row.get("quality").asText());
    assertTrue(row.get("ignition").asBoolean());
    assertEquals(12.5, row.get("params_float").get("adc1").asDouble());
    // Int64 нь JSON-д мөрөөр (output_format_json_quote_64bit_integers) — asLong хоёуланг уншина.
    assertEquals(2, row.get("params_int").size());
    assertEquals(1, row.get("params_int").get("din1").asLong());
    assertEquals(123_456, row.get("params_int").get("odo").asLong());
    assertEquals("18446744073709551615", row.get("params_str").get("big").asText());
    assertEquals("NaN", row.get("params_str").get("nan").asText());
    assertEquals("ABC\"'\\", row.get("params_str").get("vin").asText());
    assertEquals("AQI=", row.get("params_str").get("ibutton").asText());

    // FUTURE: device_time = server_time, жинхэнэ нь params_int-д.
    JsonNode fut =
        JSON.readTree(
            query(
                "SELECT toUnixTimestamp64Milli(device_time) AS t, params_int, device_time_status"
                    + " FROM positions FINAL WHERE packet_id = '"
                    + future.getPacketId()
                    + "' FORMAT JSONEachRow"));
    assertEquals(TestRecords.T0.plusSeconds(10).toEpochMilli() + 300, fut.get("t").asLong());
    assertEquals(
        TestRecords.T0.plus(Duration.ofDays(400)).toEpochMilli(),
        fut.get("params_int").get(ClickHouseRows.RAW_DEVICE_TIME).asLong());
    assertEquals("FUTURE", fut.get("device_time_status").asText());
  }

  /** raw_packets, undecoded_packets: жинхэнэ схемд бичигдэж, ижил packet_id давхардахгүй (M08). */
  @Test
  void clickHouseStoresRawAndUndecodedPackets() throws Exception {
    Stats stats = new Stats();
    var dlq = new mn.nomada.stream.dlq.RecordingDlqWriter();
    ClickHouseSink<mn.nomada.schemas.telemetry.v1.RawPacket> raw =
        new ClickHouseSink<>(
            RawPacketRows.RAW,
            stats.rawPackets,
            chUrl(),
            "gps",
            "gps",
            CH_PASSWORD,
            Duration.ofSeconds(30),
            stats,
            dlq);
    // Одоогийн цаг: TTL 30 хоног — хуучин received_at-тай мөрийг ClickHouse шууд устгана.
    long nowSec = java.time.Instant.now().getEpochSecond();
    com.google.protobuf.Timestamp now =
        com.google.protobuf.Timestamp.newBuilder().setSeconds(nowSec).build();
    byte[] packet = RawPacketRowsTest.raw().setReceivedAt(now).build().toByteArray();
    // Дахин оролдлого: ижил мессеж хоёр удаа.
    raw.handle(
        List.of(
            new ConsumerRecord<>("raw.packets", 0, 0, RawPacketRowsTest.UNIT, packet),
            new ConsumerRecord<>("raw.packets", 0, 1, RawPacketRowsTest.UNIT, packet)));
    assertEquals(
        "1\t000FAB7F\ttcp\n",
        query(
            "SELECT count(), any(payload_hex), any(transport) FROM raw_packets FINAL"
                + " WHERE packet_id = '"
                + RawPacketRowsTest.PACKET
                + "' FORMAT TSV"));

    ClickHouseSink<mn.nomada.schemas.telemetry.v1.UndecodedPacket> undecoded =
        new ClickHouseSink<>(
            RawPacketRows.UNDECODED,
            stats.undecodedPackets,
            chUrl(),
            "gps",
            "gps",
            CH_PASSWORD,
            Duration.ofSeconds(30),
            stats,
            dlq);
    byte[] unknown =
        mn.nomada.schemas.telemetry.v1.UndecodedPacket.newBuilder()
            .setRaw(RawPacketRowsTest.raw().setReceivedAt(now).clearTenantId().clearUnitId())
            .setReason(
                mn.nomada.schemas.telemetry.v1.UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE)
            .setDecoderVersion("abc123")
            .build()
            .toByteArray();
    undecoded.handle(
        List.of(new ConsumerRecord<>("raw.undecoded", 0, 0, "352098110100011", unknown)));
    assertEquals(
        "352098110100011\tunknown_device\t00000000-0000-0000-0000-000000000000\n",
        query("SELECT device_identifier, reason, tenant_id FROM undecoded_packets FORMAT TSV"));
    // Дахин задалж нөхсөн тэмдэглэгээ (ADR-0044) эх мөрийг орлоно.
    byte[] resolved =
        mn.nomada.schemas.telemetry.v1.UndecodedPacket.parseFrom(unknown).toBuilder()
            .setResolvedAt(now)
            .build()
            .toByteArray();
    undecoded.handle(
        List.of(new ConsumerRecord<>("raw.undecoded", 0, 1, "352098110100011", resolved)));
    assertEquals(
        nowSec + "\n",
        query("SELECT toUnixTimestamp(resolved_at) FROM undecoded_packets FINAL FORMAT TSV"));
    assertEquals(0, dlq.written.size());
    assertEquals(2, stats.rawPackets.rows().sum());
    assertEquals(2, stats.undecodedPackets.rows().sum());
  }

  /** Холболтын түүх (ADR-0046): дараалал алдагдсан ч sequence их мөр үлдэнэ. */
  @Test
  void clickHouseKeepsTheLatestStateOfAConnection() throws Exception {
    Stats stats = new Stats();
    var dlq = new mn.nomada.stream.dlq.RecordingDlqWriter();
    ClickHouseSink<mn.nomada.schemas.device.v1.DeviceConnection> connections =
        new ClickHouseSink<>(
            new ConnectionRows(),
            stats.connections,
            chUrl(),
            "gps",
            "gps",
            CH_PASSWORD,
            Duration.ofSeconds(30),
            stats,
            dlq);
    long now = java.time.Instant.now().getEpochSecond();
    byte[] open = ConnectionRowsTest.open(now).build().toByteArray();
    byte[] closed =
        ConnectionRowsTest.open(now)
            .setSequence(2)
            .setMessages(7)
            .setDisconnectedAt(com.google.protobuf.Timestamp.newBuilder().setSeconds(now + 5))
            .setCloseReason(
                mn.nomada.schemas.device.v1.ConnectionCloseReason
                    .CONNECTION_CLOSE_REASON_NETWORK_ERROR)
            .build()
            .toByteArray();
    String unit = RawPacketRowsTest.UNIT;
    connections.handle(List.of(new ConsumerRecord<>("device.connections", 0, 1, unit, closed)));
    connections.handle(List.of(new ConsumerRecord<>("device.connections", 0, 0, unit, open)));
    assertEquals(
        "7\tnetwork_error\t" + (now + 5) + "\n",
        query(
            "SELECT messages, close_reason, toUnixTimestamp(disconnected_at)"
                + " FROM device_connections FINAL FORMAT TSV"));
    assertEquals(0, dlq.written.size());
  }

  /** device_time-ийг ClickHouse-ийн DateTime64(3) хэлбэрээр. */
  static final class ClickHouseRowsTestTime {
    static String of(TelemetryRecord r) {
      return java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss.SSS")
          .withZone(java.time.ZoneOffset.UTC)
          .format(mn.nomada.stream.Records.effectiveTime(r));
    }
  }

  @Test
  void valkeyKeepsNewestGoodPosition() throws Exception {
    try (JedisPooled valkey =
        new JedisPooled(
            new HostAndPort(VALKEY.getHost(), VALKEY.getMappedPort(6379)),
            DefaultJedisClientConfig.builder().socketTimeoutMillis(5000).build())) {
      Stats stats = new Stats();
      ValkeySink sink = new ValkeySink(valkey, stats);
      String key = ValkeySink.stateKey(TestRecords.TENANT, TestRecords.UNIT);

      TelemetryRecord newest =
          at(100, 47.92, 106.92).setQuality(PositionQuality.POSITION_QUALITY_OK).build();
      TelemetryRecord older =
          at(50, 47.91, 106.91).setQuality(PositionQuality.POSITION_QUALITY_OK).build();
      TelemetryRecord jump =
          at(200, 43.0, 106.9).setQuality(PositionQuality.POSITION_QUALITY_JUMP).build();
      sink.handle(batch(newest, older, jump));
      // Дахин боловсруулалт — өөрчлөгдөхгүй.
      sink.handle(batch(newest));

      Map<String, String> state = valkey.hgetAll(key);
      JsonNode pos = JSON.readTree(state.get("pos"));
      assertEquals(47.92, pos.get("lat").asDouble());
      assertEquals(
          Long.toString(TestRecords.T0.plusSeconds(100).toEpochMilli()), state.get("device_ms"));
      // seen_ms: JUMP бичлэг ч гэсэн «сүүлд холбогдсон» цагийг шинэчилнэ.
      assertEquals(
          Long.toString(TestRecords.T0.plusSeconds(200).toEpochMilli() + 300),
          state.get("seen_ms"));
      assertTrue(valkey.sismember(ValkeySink.tenantKey(TestRecords.TENANT), TestRecords.UNIT));
      assertEquals(1, stats.liveUpdated.sum());
      assertEquals(2, stats.liveStale.sum());

      // Script cache хоосорсон (Valkey дахин эхэлсэн): эхний оролдлого унаж, дахин оролдоход
      // ажиллана.
      valkey.scriptFlush();
      TelemetryRecord next =
          at(300, 47.93, 106.93).setQuality(PositionQuality.POSITION_QUALITY_OK).build();
      boolean failed = false;
      try {
        sink.handle(batch(next));
      } catch (Exception e) {
        failed = true;
      }
      assertTrue(failed);
      sink.handle(batch(next));
      assertEquals(47.93, JSON.readTree(valkey.hget(key, "pos")).get("lat").asDouble());
      assertNull(valkey.hget(ValkeySink.stateKey(TestRecords.TENANT, "other"), "pos"));
    }
  }

  @Test
  void valkeyTracksLostFix() throws Exception {
    try (JedisPooled valkey =
        new JedisPooled(
            new HostAndPort(VALKEY.getHost(), VALKEY.getMappedPort(6379)),
            DefaultJedisClientConfig.builder().socketTimeoutMillis(5000).build())) {
      ValkeySink sink = new ValkeySink(valkey, new Stats());
      String unit = "0b7c3a52-2f0e-4d5e-9d53-9a3c1b1f7f10";
      String key = ValkeySink.stateKey(TestRecords.TENANT, unit);
      java.util.function.BiFunction<Integer, PositionQuality, TelemetryRecord> rec =
          (s, q) -> at(s, 47.9, 106.9).setUnitId(unit).setQuality(q).build();
      PositionQuality ok = PositionQuality.POSITION_QUALITY_OK;
      PositionQuality noFix = PositionQuality.POSITION_QUALITY_NO_FIX;
      PositionQuality zero = PositionQuality.POSITION_QUALITY_OUT_OF_RANGE;
      // Талбар байхгүй бол -1.
      java.util.function.ToLongFunction<String> second =
          f -> {
            String v = valkey.hget(key, f);
            return v == null ? -1 : (Long.parseLong(v) - TestRecords.T0.toEpochMilli()) / 1000;
          };

      // Хуучин дохиогүй бичлэг, heartbeat, үсрэлт нь GPS алдсан гэсэн үг биш.
      sink.handle(
          batch(
              rec.apply(100, ok),
              rec.apply(50, noFix),
              rec.apply(110, PositionQuality.POSITION_QUALITY_NO_POSITION),
              rec.apply(120, PositionQuality.POSITION_QUALITY_JUMP)));
      assertEquals(-1, second.applyAsLong("nofix_ms"));

      List<ConsumerRecord<String, byte[]>> lost =
          batch(rec.apply(200, zero), rec.apply(300, noFix), rec.apply(150, noFix));
      sink.handle(lost);
      sink.handle(lost);
      assertEquals(150, second.applyAsLong("nofix_from"));
      assertEquals(300, second.applyAsLong("nofix_ms"));
      assertEquals(
          TestRecords.T0.plusSeconds(100).toString(),
          JSON.readTree(valkey.hget(key, "pos")).get("device_time").asText());

      // Хожуу ирсэн байршил зөвхөн өөрөөсөө хойшхыг үлдээнэ; шинэ нь арилгана.
      sink.handle(batch(rec.apply(250, ok)));
      assertEquals(300, second.applyAsLong("nofix_from"));
      sink.handle(batch(rec.apply(400, ok)));
      assertEquals(-1, second.applyAsLong("nofix_from"));
      assertEquals(-1, second.applyAsLong("nofix_ms"));
      sink.handle(lost);
      assertEquals(-1, second.applyAsLong("nofix_ms"));
    }
  }

  private static ParamValue number(double v) {
    return ParamValue.newBuilder().setDoubleValue(v).build();
  }

  /** Параметр бүр өөрийн цагтай: хожуу ирсэн хуучин бичлэг дарахгүй, унтраалттай үеийнх тусдаа. */
  @Test
  void valkeyKeepsNewestParamWithItsTime() throws Exception {
    try (JedisPooled valkey =
        new JedisPooled(
            new HostAndPort(VALKEY.getHost(), VALKEY.getMappedPort(6379)),
            DefaultJedisClientConfig.builder().socketTimeoutMillis(5000).build())) {
      ValkeySink sink = new ValkeySink(valkey, new Stats());
      String unit = "params-unit";
      TelemetryRecord first =
          at(100)
              .setUnitId(unit)
              .setQuality(PositionQuality.POSITION_QUALITY_OK)
              .setIgnition(true)
              .putParams("fuel", number(1234.5))
              .putParams("odo", ParamValue.newBuilder().setInt64Value(9_007_199L).build())
              .putParams("door", ParamValue.newBuilder().setBoolValue(true).build())
              .putParams("vin", ParamValue.newBuilder().setStringValue("A").build())
              .putParams("nan", number(Double.NaN))
              .putParams("huge", ParamValue.newBuilder().setUint64Value(-1L).build())
              .build();
      // Байршилгүй, асаалт унтраалттай; түлшний мэдрэгч тэжээлгүй болж 0 илгээсэн.
      TelemetryRecord off =
          at(200)
              .setUnitId(unit)
              .clearPosition()
              .setQuality(PositionQuality.POSITION_QUALITY_NO_POSITION)
              .setIgnition(false)
              .putParams("fuel", number(0))
              .build();
      TelemetryRecord late =
          at(50)
              .setUnitId(unit)
              .setQuality(PositionQuality.POSITION_QUALITY_OK)
              .putParams("fuel", number(7))
              .putParams("temp", number(-3.5))
              .build();
      sink.handle(batch(first, off, late));
      sink.handle(batch(late, first));

      long t0 = TestRecords.T0.toEpochMilli();
      String key = ValkeySink.paramsKey(TestRecords.TENANT, unit);
      assertEquals(
          Map.of(
              "1fuel", (t0 + 100_000) + ":1234.5",
              "1odo", (t0 + 100_000) + ":9007199",
              "1door", (t0 + 100_000) + ":1",
              "0fuel", (t0 + 200_000) + ":0.0",
              "1temp", (t0 + 50_000) + ":-3.5"),
          valkey.hgetAll(key));

      // Санамсаргүй нэр илгээдэг төхөөрөмж: шинэ нэр хязгаараас хэтрэхгүй, хуучин нь шинэчлэгдсээр.
      for (int part = 0; part < 4; part++) {
        TelemetryRecord.Builder many = at(300 + part).setUnitId(unit);
        for (int i = 0; i < 300; i++) {
          many.putParams("p" + part + "_" + i, number(i));
        }
        sink.handle(batch(many.build()));
      }
      sink.handle(batch(at(400).setUnitId(unit).putParams("fuel", number(8)).build()));
      assertEquals(ValkeySink.MAX_FIELDS, valkey.hlen(key));
      assertEquals((t0 + 400_000) + ":8.0", valkey.hget(key, "1fuel"));
    }
  }
}
