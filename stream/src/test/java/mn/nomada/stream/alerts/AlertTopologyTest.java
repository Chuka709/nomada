package mn.nomada.stream.alerts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Properties;
import mn.nomada.schemas.alert.v1.AlertEvent;
import mn.nomada.schemas.alert.v1.AlertSensor;
import mn.nomada.schemas.alert.v1.Geofence;
import mn.nomada.schemas.telemetry.v1.ParamValue;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.schemas.unit.v1.UnitGroups;
import mn.nomada.schemas.unit.v1.UnitSensor;
import mn.nomada.stream.TestRecords;
import mn.nomada.stream.Topics;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;
import org.apache.kafka.common.serialization.ByteArraySerializer;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.apache.kafka.common.serialization.StringSerializer;
import org.apache.kafka.streams.StreamsConfig;
import org.apache.kafka.streams.TestInputTopic;
import org.apache.kafka.streams.TestOutputTopic;
import org.apache.kafka.streams.TopologyTestDriver;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** telemetry.clean → alert.events: дүрмийн хуулбар, чанар, мэдрэгчгүй машин, төлөвийн сан. */
class AlertTopologyTest {

  private static final String TENANT = TestRecords.TENANT;
  private static final String UNIT = TestRecords.UNIT;
  private static final String ZONE = "44444444-4444-4444-8444-444444444444";
  private static final String GROUP = "55555555-5555-4555-8555-555555555555";

  private final RuleBook book = new RuleBook();
  private final RuleBook.Copy copy = book.new Copy();
  private final AlertStats stats = new AlertStats(new SimpleMeterRegistry());
  private long lag;
  private TopologyTestDriver driver;
  private TestInputTopic<String, byte[]> in;
  private TestOutputTopic<String, byte[]> out;

  @BeforeEach
  void start(@TempDir Path state) {
    Properties p = new Properties();
    // Ердийн хавтсанд тасарсан өмнөх ажиллуулалтын төлөв үлдэж болно.
    p.put(StreamsConfig.STATE_DIR_CONFIG, state.toString());
    p.put(StreamsConfig.APPLICATION_ID_CONFIG, "alerts-test");
    p.put(StreamsConfig.BOOTSTRAP_SERVERS_CONFIG, "unused:9092");
    driver = new TopologyTestDriver(AlertTopology.build(book, stats, () -> lag), p, TestRecords.T0);
    in =
        driver.createInputTopic(
            Topics.TELEMETRY_CLEAN, new StringSerializer(), new ByteArraySerializer());
    out =
        driver.createOutputTopic(
            Topics.ALERT_EVENTS, new StringDeserializer(), new ByteArrayDeserializer());
    copy.install();
  }

  @AfterEach
  void stop() {
    driver.close();
  }

  private void rule(mn.nomada.schemas.alert.v1.AlertRule rule) {
    copy.apply(Topics.ALERT_RULES, rule.getRuleId(), rule.toByteArray());
    copy.compile();
  }

  private void send(TelemetryRecord.Builder r) {
    in.pipeInput(UNIT, r.build().toByteArray());
  }

  private static TelemetryRecord.Builder at(long seconds, double speed) {
    TelemetryRecord.Builder r =
        TestRecords.at(seconds).setQuality(PositionQuality.POSITION_QUALITY_OK);
    r.getPositionBuilder().setSpeedKmh(speed);
    return r;
  }

  private List<AlertEvent> events() throws Exception {
    List<AlertEvent> list = new java.util.ArrayList<>();
    for (byte[] b : out.readValuesToList()) {
      list.add(AlertEvent.parseFrom(b));
    }
    return list;
  }

  @Test
  void startsAndEndsOnce() throws Exception {
    rule(EvaluatorTest.rule(EvaluatorTest.speedSpec(80, 30, 900)).build());
    for (int s = 0; s <= 60; s += 10) {
      send(at(s, 95));
    }
    send(at(70, 20));
    List<AlertEvent> e = events();
    assertEquals(2, e.size());
    assertFalse(e.get(0).hasEndedAt());
    assertTrue(e.get(1).hasEndedAt());
    assertEquals(UNIT, e.get(0).getUnitId());
    assertEquals(1, stats.started.count());
    assertEquals(1, stats.ended.count());
  }

  @Test
  void ignoresBadPositionsAndUnitsWithoutRules() throws Exception {
    send(at(0, 95));
    assertNull(driver.getKeyValueStore(AlertTopology.STATE_STORE).get(UNIT));
    rule(EvaluatorTest.rule(EvaluatorTest.speedSpec(80, 0, 0)).build());
    send(at(10, 95).setQuality(PositionQuality.POSITION_QUALITY_JUMP));
    assertEquals(0, events().size());
    send(at(20, 95));
    assertEquals(1, events().size());
    // Унтраасан дүрэм: анхааруулга дуусч, төлөв арилна.
    copy.apply(Topics.ALERT_RULES, EvaluatorTest.RULE, null);
    copy.compile();
    send(at(30, 95));
    assertTrue(events().getFirst().hasEndedAt());
    assertNull(driver.getKeyValueStore(AlertTopology.STATE_STORE).get(UNIT));
  }

  @Test
  void ignitionRuleSkipsUnitsWithoutSensor() throws Exception {
    rule(
        EvaluatorTest.rule(
                "{\"match\":\"all\",\"conditions\":[{\"type\":\"ignition\",\"on\":true}],"
                    + "\"schedule\":null,\"min_duration_s\":0,\"cooldown_s\":0}")
            .build());
    UnitGroups.Builder unit = UnitGroups.newBuilder().setTenantId(TENANT).setUnitId(UNIT);
    copy.apply(Topics.UNIT_GROUPS, UNIT, unit.setIgnitionDisabled(true).build().toByteArray());
    send(at(0, 0).setIgnition(false));
    send(at(10, 0).setIgnition(true));
    assertEquals(0, events().size());
    copy.apply(Topics.UNIT_GROUPS, UNIT, unit.setIgnitionDisabled(false).build().toByteArray());
    send(at(20, 0).setIgnition(false));
    send(at(30, 0).setIgnition(true));
    assertEquals(1, events().size());
  }

  private void sensor(String id, String name, String spec) {
    copy.apply(
        Topics.UNIT_SENSORS,
        id,
        UnitSensor.newBuilder()
            .setTenantId(TENANT)
            .setUnitId(UNIT)
            .setSensorId(id)
            .setName(name)
            .setSpecJson(spec)
            .setUnit("В")
            .setKind("voltage")
            .build()
            .toByteArray());
  }

  private static TelemetryRecord.Builder volts(long seconds, double v) {
    return at(seconds, 50)
        .putParams(
            "power",
            mn.nomada.schemas.telemetry.v1.ParamValue.newBuilder().setDoubleValue(v).build());
  }

  @Test
  void sensorLimitUsesTheUnitsOwnSensor() throws Exception {
    String spec =
        "{\"sources\":[{\"param\":\"power\",\"factor\":1}],\"only_ignition_on\":true,"
            + "\"calibrations\":[{\"valid_from\":null,\"valid_min\":1,\"valid_max\":null,\"table\":[]}]}";
    rule(
        EvaluatorTest.rule(
                "{\"match\":\"all\",\"conditions\":[{\"type\":\"sensor\",\"name\":\"Тэжээл\","
                    + "\"op\":\"below\",\"value\":22}],\"schedule\":null,\"min_duration_s\":0,"
                    + "\"cooldown_s\":0}")
            .build());
    // Мэдрэгчгүй машинд дүрэм биелэхгүй.
    send(volts(0, 20));
    assertEquals(0, events().size());
    sensor("s1", "тэжээл", spec);
    send(volts(10, 28).setIgnition(true));
    send(volts(20, 21).setIgnition(true));
    AlertSensor low = events().getFirst().getSensors(0);
    assertEquals(
        "тэжээл voltage В below",
        low.getName() + " " + low.getKind() + " " + low.getUnit() + " " + low.getOp());
    assertEquals(22, low.getLimit());
    assertEquals(21, low.getValue());
    // Хамгийн бага нь; хязгаар руугаа ойртсон утга түүнийг дарахгүй.
    send(volts(24, 19.5).setIgnition(true));
    send(volts(27, 21.5).setIgnition(true));
    // Унтраахад дуусна; зөв хүрээнээс гадуур утга нь утга биш.
    send(volts(30, 20).setIgnition(false));
    AlertEvent ended = events().getFirst();
    assertTrue(ended.hasEndedAt());
    assertEquals(19.5, ended.getSensors(0).getValue());
    send(volts(40, 0.5).setIgnition(true));
    assertEquals(0, events().size());
    // Байршилгүй бичлэгээс ч.
    send(volts(50, 21).setIgnition(true).clearPosition());
    assertEquals(21, events().getFirst().getSensors(0).getValue());
    // Устгаад ижил нэрээр дахин үүсгэсэн: tombstone нь хожуу ирсэн ч шинэ нь үлдэнэ.
    sensor("s2", "Тэжээл", spec);
    copy.apply(Topics.UNIT_SENSORS, "s1", null);
    send(volts(60, 21).setIgnition(true));
    assertEquals(0, events().size());
    copy.apply(Topics.UNIT_SENSORS, "s2", null);
    send(volts(70, 21).setIgnition(true));
    assertTrue(events().getFirst().hasEndedAt());
  }

  @Test
  void groupScopeAndGeofenceThatArrivesLater() throws Exception {
    // Дүрэм геозоноосоо түрүүлж ирсэн: «гарсан» гэж худал мэдэгдэхгүй.
    rule(
        EvaluatorTest.rule(
                "{\"match\":\"all\",\"conditions\":[{\"type\":\"geofence\",\"state\":\"outside\"}],"
                    + "\"schedule\":null,\"min_duration_s\":0,\"cooldown_s\":0}")
            .setAllUnits(false)
            .addUnitGroupIds(GROUP)
            .addGeofenceIds(ZONE)
            .build());
    copy.apply(
        Topics.UNIT_GROUPS,
        UNIT,
        UnitGroups.newBuilder()
            .setTenantId(TENANT)
            .setUnitId(UNIT)
            .addGroupIds(GROUP)
            .build()
            .toByteArray());
    send(at(0, 0));
    send(at(10, 0));
    Geofence zone =
        Geofence.newBuilder()
            .setTenantId(TENANT)
            .setGeofenceId(ZONE)
            .setShapeJson(
                "{\"kind\":\"circle\",\"geometry\":{\"type\":\"Point\","
                    + "\"coordinates\":[106.9177,47.9184]},\"radius_m\":200,\"width_m\":null}")
            .build();
    copy.apply(Topics.GEOFENCES, ZONE, zone.toByteArray());
    copy.compile();
    send(at(20, 0));
    assertEquals(0, events().size());
    TelemetryRecord.Builder away = at(30, 40);
    away.getPositionBuilder().setLatitude(47.93);
    send(away);
    assertEquals(1, events().size());
    // Өөр байгууллагын ижил id-тай мессеж энэ дүрмийг өөрчлөхгүй.
    copy.apply(
        Topics.GEOFENCES,
        ZONE,
        zone.toBuilder().setTenantId("99999999-9999-4999-8999-999999999999").build().toByteArray());
    copy.compile();
    send(at(40, 0));
    assertEquals(0, events().size());
  }

  private static mn.nomada.schemas.alert.v1.AlertRule only(String condition) {
    return EvaluatorTest.rule(
            "{\"match\":\"all\",\"conditions\":["
                + condition
                + "],\"schedule\":null,\"min_duration_s\":0,\"cooldown_s\":0}")
        .build();
  }

  private static final String OFFLINE =
      "{\"type\":\"offline\",\"moving_min\":10,\"stopped_min\":1440}";

  @Test
  void sosWithoutPosition() throws Exception {
    rule(only("{\"type\":\"sos\"}"));
    TelemetryRecord.Builder r =
        TestRecords.at(0)
            .clearPosition()
            .setQuality(PositionQuality.POSITION_QUALITY_NO_POSITION)
            .putParams("alarm", ParamValue.newBuilder().setStringValue("sos").build());
    send(r);
    AlertEvent e = events().getFirst();
    assertFalse(e.hasLatitude());
    assertFalse(e.getLate());
    // Байршил мэдэгдсэний дараа GPS алдагдвал сүүлийн байрлалаар.
    send(at(600, 0));
    send(r.setDeviceTime(TestRecords.ts(TestRecords.T0.plusSeconds(1200))));
    List<AlertEvent> next = events();
    assertTrue(next.get(0).hasEndedAt());
    assertEquals(47.9184, next.get(1).getLatitude());
  }

  @Test
  void silentUnitIsReportedOnceAndEndsWhenItReturns() throws Exception {
    rule(only(OFFLINE));
    send(at(0, 60));
    driver.advanceWallClockTime(Duration.ofMinutes(9));
    assertEquals(0, events().size());
    driver.advanceWallClockTime(Duration.ofMinutes(2));
    AlertEvent e = events().getFirst();
    assertEquals(TestRecords.ts(TestRecords.T0), e.getStartedAt());
    assertEquals(TestRecords.ts(TestRecords.T0.plusMillis(600_300)), e.getFiredAt());
    assertFalse(e.getLate());
    driver.advanceWallClockTime(Duration.ofMinutes(20));
    assertEquals(0, events().size());
    // Хар хайрцгийн хуучин бичлэг ч холболт сэргэснийг илтгэнэ.
    send(at(-60, 60).setServerTime(TestRecords.ts(TestRecords.T0.plusSeconds(1900))));
    AlertEvent end = events().getFirst();
    assertEquals(e.getAlertId(), end.getAlertId());
    assertEquals(TestRecords.ts(TestRecords.T0.plusSeconds(1900)), end.getEndedAt());
  }

  @Test
  void doesNotBlameUnitsWhileWeAreBehind() throws Exception {
    rule(only(OFFLINE));
    send(at(0, 60));
    lag = 100_000;
    driver.advanceWallClockTime(Duration.ofMinutes(15));
    lag = -1;
    driver.advanceWallClockTime(Duration.ofMinutes(1));
    assertEquals(0, events().size());
    lag = 0;
    // Гүйцмэгц биш: эхний тойрогт бусад partition-тойгоо мэдээллээ нийлүүлнэ.
    driver.advanceWallClockTime(Duration.ofMinutes(1));
    assertEquals(0, events().size());
    driver.advanceWallClockTime(Duration.ofMinutes(1));
    // Дараа нь мэдсэн тул хоцорсон: төвд орно, цонх гарахгүй.
    assertTrue(events().getFirst().getLate());
  }

  @Test
  void holdsWhenEveryoneGoesSilentTogether() throws Exception {
    rule(only(OFFLINE));
    for (int i = 0; i < 4; i++) {
      String unit = UNIT.substring(0, 35) + i;
      in.pipeInput(unit, at(i, 60).setUnitId(unit).build().toByteArray());
    }
    driver.advanceWallClockTime(Duration.ofMinutes(30));
    driver.advanceWallClockTime(Duration.ofMinutes(1));
    assertEquals(0, events().size());
    assertEquals(4, stats.held.values().stream().mapToInt(Integer::intValue).sum());
    // Үлдсэн нь эргэж ирсэн ч нэг нь ирээгүй бол тэр нь үнэхээр тасарсан.
    for (int i = 1; i < 4; i++) {
      String unit = UNIT.substring(0, 35) + i;
      in.pipeInput(unit, at(1800, 60).setUnitId(unit).build().toByteArray());
    }
    driver.advanceWallClockTime(Duration.ofSeconds(60));
    List<AlertEvent> e = events();
    assertEquals(1, e.size());
    assertEquals(UNIT.substring(0, 35) + 0, e.getFirst().getUnitId());
  }
}
