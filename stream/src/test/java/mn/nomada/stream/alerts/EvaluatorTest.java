package mn.nomada.stream.alerts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import java.util.stream.Stream;
import mn.nomada.schemas.alert.v1.AlertEvent;
import mn.nomada.schemas.alert.v1.AlertRule;
import mn.nomada.stream.Records;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;

/** Түүхээр турших (API, TypeScript) ба энэ шалгагч ижил үр дүн өгнө: нийтлэг жишээнүүд. */
class EvaluatorTest {

  static final String TENANT = "11111111-1111-4111-8111-111111111111";
  static final String UNIT = "22222222-2222-4222-8222-222222222222";
  static final String RULE = "33333333-3333-4333-8333-333333333333";
  private static final ObjectMapper JSON = new ObjectMapper();

  static AlertRule.Builder rule(String spec) {
    return AlertRule.newBuilder()
        .setTenantId(TENANT)
        .setRuleId(RULE)
        .setVersion(1)
        .setName("Дүрэм")
        .setSeverity("warning")
        .setTimezone("Asia/Ulaanbaatar")
        .setSpecJson(spec)
        .setAllUnits(true);
  }

  static String speedSpec(int over, int minDuration, int cooldown) {
    return "{\"match\":\"all\",\"conditions\":[{\"type\":\"speed\",\"over_kmh\":"
        + over
        + "}],\"schedule\":null,\"min_duration_s\":"
        + minDuration
        + ",\"cooldown_s\":"
        + cooldown
        + "}";
  }

  private static Evaluator.Point point(long t, double speed) {
    return new Evaluator.Point(t, t + 300, 47.9, 106.9, speed, null);
  }

  private static List<AlertEvent> run(UnitState s, List<Rule> rules, Evaluator.Point... points) {
    List<AlertEvent> out = new ArrayList<>();
    for (Evaluator.Point p : points) {
      Evaluator.step(s, TENANT, UNIT, p, rules, out::add);
    }
    return out;
  }

  @TestFactory
  Stream<DynamicTest> sharedCases() throws IOException {
    JsonNode file = JSON.readTree(Path.of("../schemas/alert-rules/cases.json").toFile());
    long t0 = Instant.parse(file.path("start").asText()).toEpochMilli();
    List<DynamicTest> tests = new ArrayList<>();
    for (JsonNode c : file.path("cases")) {
      tests.add(
          DynamicTest.dynamicTest(
              c.path("name").asText(),
              () -> {
                List<Zone> zones = new ArrayList<>();
                c.path("zones")
                    .forEach(z -> zones.add(Zone.parse(file.at("/zones/" + z.asText()))));
                Rule rule =
                    Rule.compile(
                        rule(c.path("rule").toString())
                            .setTimezone(file.path("timezone").asText())
                            .build(),
                        zones,
                        true);
                Map<String, List<Long>> got = new LinkedHashMap<>();
                byte[] state = null;
                Consumer<AlertEvent> out =
                    e ->
                        got.put(
                            e.getAlertId(),
                            List.of(
                                seconds(e.getStartedAt(), t0),
                                seconds(e.getFiredAt(), t0),
                                e.hasEndedAt() ? seconds(e.getEndedAt(), t0) : -1L));
                List<Rule> rules = List.of(rule);
                for (JsonNode p : c.path("points")) {
                  long t = t0 + p.get(0).asLong() * 1000;
                  // Цэг бүрийн дараа байт руу хөрвүүлж сэргээнэ: төлөв бүрэн хадгалагддагийг давхар
                  // шалгана.
                  UnitState s = UnitState.fromBytes(state);
                  Evaluator.silent(s, UNIT, t, rules, seen -> false, out);
                  Evaluator.connected(s, t, rules, out);
                  Signals signals =
                      Signals.parse(
                          p.path(5).isNumber() ? p.path(5).asDouble() : null, p.path(6).asText());
                  // Нөхцөл бүр өөрийн дарааллаар асуудаг: нэр нь ижил байж болно.
                  java.util.Iterator<JsonNode> values = p.path(7).iterator();
                  Evaluator.Sensors sensors =
                      name -> {
                        JsonNode v = values.hasNext() ? values.next() : null;
                        return v == null || v.isNull()
                            ? null
                            : v.isNumber() ? new Sensor.Reading(v.asDouble()) : Sensor.Reading.NONE;
                      };
                  boolean noFix = p.get(1).asDouble() == 0 && p.get(2).asDouble() == 0;
                  if (p.get(1).isNull() || noFix) {
                    Evaluator.signal(
                        s,
                        TENANT,
                        UNIT,
                        t,
                        t,
                        p.get(4).isNull() ? null : p.get(4).asBoolean(),
                        noFix && !p.get(1).isNull(),
                        signals,
                        sensors,
                        rules,
                        out);
                  } else {
                    Evaluator.step(
                        s,
                        TENANT,
                        UNIT,
                        new Evaluator.Point(
                            t,
                            t,
                            p.get(1).asDouble(),
                            p.get(2).asDouble(),
                            p.get(3).isNull() ? null : p.get(3).asDouble(),
                            p.get(4).isNull() ? null : p.get(4).asBoolean(),
                            signals,
                            sensors),
                        rules,
                        out);
                  }
                  state = s.toBytes();
                }
                if (c.has("until")) {
                  long until = t0 + c.path("until").asLong() * 1000;
                  Evaluator.silent(
                      UnitState.fromBytes(state), UNIT, until, rules, seen -> false, out);
                }
                List<List<Long>> expected = new ArrayList<>();
                for (JsonNode e : c.path("expect")) {
                  expected.add(
                      List.of(
                          e.get(0).asLong(),
                          e.get(1).asLong(),
                          e.get(2).isNull() ? -1L : e.get(2).asLong()));
                }
                assertEquals(expected, List.copyOf(got.values()));
              }));
    }
    return tests.stream();
  }

  private static long seconds(com.google.protobuf.Timestamp ts, long t0) {
    return (Records.instant(ts).toEpochMilli() - t0) / 1000;
  }

  @Test
  void eventCarriesRuleAndPeak() {
    Rule r = Rule.compile(rule(speedSpec(80, 0, 0)).setVersion(4).build(), List.of(), true);
    List<AlertEvent> e =
        run(new UnitState(), List.of(r), point(1000, 90), point(2000, 120.04), point(3000, 10));
    assertEquals(2, e.size());
    assertEquals(e.get(0).getAlertId(), e.get(1).getAlertId());
    assertEquals(4, e.get(0).getRuleVersion());
    assertEquals(90, e.get(0).getMaxSpeedKmh());
    assertEquals(120, e.get(1).getMaxSpeedKmh());
    assertEquals(3, e.get(1).getEndedAt().getSeconds());
    assertFalse(e.get(0).getLate());
  }

  @Test
  void olderPointChangesNothing() {
    Rule r = Rule.compile(rule(speedSpec(80, 0, 0)).build(), List.of(), true);
    UnitState s = new UnitState();
    assertEquals(1, run(s, List.of(r), point(5000, 90)).size());
    byte[] before = s.toBytes();
    assertFalse(Evaluator.step(s, TENANT, UNIT, point(4000, 10), List.of(r), e -> {}));
    assertFalse(Evaluator.step(s, TENANT, UNIT, point(5000, 10), List.of(r), e -> {}));
    org.junit.jupiter.api.Assertions.assertArrayEquals(before, s.toBytes());
  }

  @Test
  void oldSosIsRecordedOnceAtItsOwnTime() {
    Rule r =
        Rule.compile(
            rule("{\"match\":\"all\",\"conditions\":[{\"type\":\"sos\"}],\"schedule\":null,"
                    + "\"min_duration_s\":0,\"cooldown_s\":0}")
                .build(),
            List.of(),
            true);
    UnitState s = new UnitState();
    long now = 3_600_000;
    run(s, List.of(r), point(now, 50));
    Signals sos = Signals.parse(null, "sos");
    List<AlertEvent> e = new ArrayList<>();
    // Шинээс нь хуучин руу илгээдэг төхөөрөмж: нэг даралтын давтан дохио.
    for (long t : new long[] {1_000_000, 990_000, 980_000}) {
      Evaluator.step(
          s,
          TENANT,
          UNIT,
          new Evaluator.Point(t, now, 47.5, 106.5, 40.0, null, sos, Evaluator.Sensors.ABSENT),
          List.of(r),
          e::add);
    }
    assertEquals(2, e.size());
    assertEquals(1000, e.get(0).getStartedAt().getSeconds());
    assertEquals(47.5, e.get(0).getLatitude());
    assertTrue(e.get(0).getLate());
    assertTrue(e.get(1).hasEndedAt());
    // Саяхных бол одоо үргэлжилж буй анхааруулга.
    e.clear();
    Evaluator.signal(
        s,
        TENANT,
        UNIT,
        now - 60_000,
        now,
        null,
        false,
        sos,
        Evaluator.Sensors.ABSENT,
        List.of(r),
        e::add);
    assertEquals(1, e.size());
    assertFalse(e.getFirst().hasEndedAt());
    assertFalse(e.getFirst().getLate());
  }

  /** Өмнөх хувилбарын бичсэн төлөвт GPS-ийн талбар байхгүй: уншигдаж, дохиотой гэж тооцогдоно. */
  @Test
  void readsStateWrittenWithoutGpsField() {
    UnitState s = new UnitState();
    s.lastT = 5;
    s.noFixAt = 7;
    byte[] bytes = s.toBytes();
    assertEquals(7, UnitState.fromBytes(bytes).noFixAt);
    UnitState old = UnitState.fromBytes(java.util.Arrays.copyOf(bytes, bytes.length - Long.BYTES));
    assertEquals(5, old.lastT);
    assertEquals(Long.MIN_VALUE, old.noFixAt);
  }

  @Test
  void lateWhenServerReceivedMuchLater() {
    Rule r = Rule.compile(rule(speedSpec(80, 0, 0)).build(), List.of(), true);
    List<AlertEvent> e =
        run(new UnitState(), List.of(r), new Evaluator.Point(0, 120_001, 47.9, 106.9, 90.0, null));
    assertTrue(e.getFirst().getLate());
  }

  @Test
  void removedOrChangedRuleEndsItsAlert() {
    Rule r = Rule.compile(rule(speedSpec(80, 0, 900)).build(), List.of(), true);
    UnitState s = new UnitState();
    run(s, List.of(r), point(1000, 90));
    // Нэр солигдоход үргэлжилнэ.
    Rule renamed =
        Rule.compile(rule(speedSpec(80, 0, 900)).setName("Өөр").build(), List.of(), true);
    assertEquals(0, run(s, List.of(renamed), point(2000, 90)).size());
    // Хязгаар солигдоход хуучин нь дуусаж, шинээр эхэлнэ.
    Rule stricter = Rule.compile(rule(speedSpec(70, 0, 900)).build(), List.of(), true);
    List<AlertEvent> changed = run(s, List.of(stricter), point(3000, 90));
    assertEquals(2, changed.size());
    assertTrue(changed.get(0).hasEndedAt());
    assertFalse(changed.get(1).hasEndedAt());
    // Унтраахад дуусна, төлөв үлдэхгүй.
    assertTrue(run(s, List.of(), point(4000, 90)).getFirst().hasEndedAt());
    assertTrue(s.rules.isEmpty());
  }

  @Test
  void quickDisableAndEnableStartsNewAlert() {
    AlertRule.Builder b = rule(speedSpec(80, 0, 900));
    UnitState s = new UnitState();
    run(s, List.of(Rule.compile(b.build(), List.of(), true)), point(1000, 90));
    // Унтрааж (2), асаах (3) хооронд машин мэдээ илгээгээгүй.
    Rule again = Rule.compile(b.setVersion(3).setLastDisabledVersion(2).build(), List.of(), true);
    List<AlertEvent> events = run(s, List.of(again), point(2000, 90));
    assertEquals(2, events.size());
    assertTrue(events.get(0).hasEndedAt());
    assertFalse(events.get(1).hasEndedAt());
    assertEquals(3, events.get(1).getRuleVersion());
  }

  @Test
  void waitsForMissingGeofence() {
    String spec =
        "{\"match\":\"all\",\"conditions\":[{\"type\":\"geofence\",\"state\":\"outside\"}],"
            + "\"schedule\":null,\"min_duration_s\":0,\"cooldown_s\":0}";
    Rule r = Rule.compile(rule(spec).addGeofenceIds("x").build(), List.of(), false);
    assertFalse(r.ready);
    assertEquals(0, run(new UnitState(), List.of(r), point(0, 0), point(1000, 0)).size());
  }

  /** Анхааруулгад хамгийн их хазайсан утга орно; дараагийн анхааруулга өмнөхийн утгыг авахгүй. */
  @Test
  void sensorAlertCarriesWorstValue() {
    for (boolean above : new boolean[] {true, false}) {
      Rule r =
          Rule.compile(
              rule("{\"match\":\"all\",\"conditions\":[{\"type\":\"sensor\",\"name\":\"Дулаан\",\"op\":\""
                      + (above ? "above" : "below")
                      + "\",\"value\":0}],\"schedule\":null,\"min_duration_s\":60,\"cooldown_s\":0}")
                  .build(),
              List.of(),
              true);
      int sign = above ? 1 : -1;
      double[] values = {-1, 3, 5, 9, 4, -1, 2, 1, -1};
      UnitState s = new UnitState();
      List<AlertEvent> out = new ArrayList<>();
      for (int i = 0; i < values.length; i++) {
        double v = sign * values[i];
        long t = 1_800_000_000_000L + i * 40_000L;
        Evaluator.Sensors sensors =
            new Evaluator.Sensors() {
              @Override
              public Sensor.Reading read(String name) {
                return new Sensor.Reading(v);
              }

              @Override
              public Sensor.Label label(String name) {
                return new Sensor.Label("Дулаан", "temperature", "°C");
              }
            };
        Evaluator.step(
            s,
            TENANT,
            UNIT,
            new Evaluator.Point(t, t, 47.9, 106.9, 10.0, null, Signals.NONE, sensors),
            List.of(r),
            out::add);
        s = UnitState.fromBytes(s.toBytes());
      }
      // 60 с-ийн босго давах үед 9, эхний анхааруулгын төгсгөлд 9; хоёр дахь нь 60 с хүрээгүй.
      assertEquals(2, out.size());
      for (AlertEvent e : out) {
        assertEquals(1, e.getSensorsCount());
        assertEquals("Дулаан", e.getSensors(0).getName());
        assertEquals("temperature", e.getSensors(0).getKind());
        assertEquals("°C", e.getSensors(0).getUnit());
        assertEquals(above ? "above" : "below", e.getSensors(0).getOp());
        assertEquals(0, e.getSensors(0).getLimit());
        assertEquals(sign * 9, e.getSensors(0).getValue());
      }

      // Шинэ анхааруулга: өмнөх 9 биш, өөрийнх нь 2.
      long t1 = 1_800_000_000_000L + values.length * 40_000L;
      for (int i = 0; i < 3; i++) {
        long t = t1 + i * 40_000L;
        double v = sign * (2 - i * 0.5);
        Evaluator.step(
            s,
            TENANT,
            UNIT,
            new Evaluator.Point(
                t, t, 47.9, 106.9, 10.0, null, Signals.NONE, name -> new Sensor.Reading(v)),
            List.of(r),
            out::add);
      }
      assertEquals(3, out.size());
      assertEquals(sign * 2, out.get(2).getSensors(0).getValue());
    }
  }
}
