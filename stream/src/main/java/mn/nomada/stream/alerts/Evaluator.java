package mn.nomada.stream.alerts;

import com.google.protobuf.InvalidProtocolBufferException;
import com.google.protobuf.Timestamp;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.LongPredicate;
import mn.nomada.schemas.alert.v1.AlertEvent;
import mn.nomada.schemas.alert.v1.AlertSensor;
import mn.nomada.stream.alerts.UnitState.Measured;
import mn.nomada.stream.alerts.UnitState.RuleState;
import mn.nomada.stream.alerts.UnitState.Spot;
import mn.nomada.stream.alerts.UnitState.Worst;
import org.jspecify.annotations.Nullable;

/**
 * Нэг цэгээр машины бүх дүрмийг урагшлуулна (ADR-0019 §3–5). {@code api/src/alerts/evaluate.ts}-тэй
 * ижил дүрэм: аль нэгийг өөрчилбөл {@code schemas/alert-rules/cases.json}-ийн жишээг хамт өөрчилнө.
 */
final class Evaluator {

  private static final double SPEED_HYSTERESIS_KMH = 5;
  private static final double STOP_BELOW_KMH = 3;
  private static final double MOVE_FROM_KMH = 8;
  private static final double STOP_RADIUS_M = 100;

  /** Ийм завсарт хурд ямар байсныг мэдэхгүй: хурдны нөхцөл тасарсанд тооцогдоно. */
  private static final long GAP_MS = 5 * 60_000;

  /** Хөдөлгөөн: ийм удаан зогсвол дууссан (гэрлэн дохио, түгжрэл биш). */
  private static final long MOVE_ENDS_MS = 5 * 60_000;

  /** Ийм завсарт машин хөдөлсөн эсэхийг мэдэхгүй. */
  private static final long MOVE_GAP_MS = 30 * 60_000;

  /** Чирэх: асаалтгүйгээр ийм зай шилжвэл; ийм удаан зогсвол дууссан. */
  private static final double TOW_M = 200;

  private static final long TOW_ENDS_MS = 10 * 60_000;

  /** Тэжээл: үүнээс доош бол салгасан (суларсан зайнаас ялгана). */
  private static final double POWER_MIN_V = 5;

  /** Хүчдэл хэмждэггүй төхөөрөмж тасарсан хэвээр байхад дохиогоо давтдаг. */
  private static final long CUT_HOLD_MS = 10 * 60_000;

  /** Товчийг нэг дарахад дохио хэд хэд ирдэг: нэг анхааруулга. */
  private static final long SOS_HOLD_MS = 5 * 60_000;

  /** Мэдрэгчийн утга дараагийн хэмжилт хүртэл, гэхдээ ийм хугацаанаас ихгүй хүчинтэй. */
  private static final long SENSOR_HOLD_MS = 2 * 3_600_000;

  /** Нэг бичлэгийн мэдрэгчийн хэмжилт, жижиг үсгээрх нэрээр; параметр нь ирээгүй бол null. */
  @FunctionalInterface
  interface Sensors {
    Sensors ABSENT = name -> null;

    Sensor.@Nullable Reading read(String name);

    /** Анхааруулгад харуулах нэр, төрөл, нэгж. */
    default Sensor.Label label(String name) {
      return new Sensor.Label(name, "", "");
    }
  }

  /** Үүнээс их хоцорч ирсэн мэдээллийн анхааруулга зөвхөн төвд орно (ADR-0019 §4). */
  static final long LATE_MS = 2 * 60_000;

  /**
   * Нэг цэг.
   *
   * @param t төхөөрөмжийн цаг, Unix мс
   * @param serverT gateway хүлээн авсан цаг
   * @param speed км/ц; мэдээлэлгүй бол null
   * @param ignition мэдээлэлгүй эсвэл мэдрэгчгүй машинд null
   */
  record Point(
      long t,
      long serverT,
      double lat,
      double lon,
      @Nullable Double speed,
      @Nullable Boolean ignition,
      Signals signals,
      Sensors sensors) {
    Point(
        long t,
        long serverT,
        double lat,
        double lon,
        @Nullable Double speed,
        @Nullable Boolean ignition) {
      this(t, serverT, lat, lon, speed, ignition, Signals.NONE, Sensors.ABSENT);
    }
  }

  private Evaluator() {}

  /**
   * Нэг цэг боловсруулж, эхэлсэн/дууссан анхааруулгыг {@code out}-д өгнө.
   *
   * @param rules машинд хамаарах бүх дүрэм; төлөвт байгаа ч энд байхгүй дүрмийн анхааруулга
   *     хаагдана
   * @return false — өмнө тооцсон цагаас хуучин (эсвэл ижил) цэг, төлөв хөндөгдөөгүй
   */
  static boolean step(
      UnitState s,
      String tenant,
      String unit,
      Point raw,
      List<Rule> rules,
      Consumer<AlertEvent> out) {
    if (raw.t() <= s.lastT) {
      Spot at = new Spot(raw.t(), raw.lat(), raw.lon());
      urgent(s, tenant, unit, at, raw.serverT(), raw.signals(), rules, out);
      return false;
    }
    // Хурд Float32-оор хадгалагддаг: яг 80 км/ц нь 80.00003 болж ирдэг тул 0.1 хүртэл тоймлоно.
    Double speed = raw.speed() == null ? null : Math.round(raw.speed() * 10) / 10.0;
    Point p =
        new Point(
            raw.t(),
            raw.serverT(),
            raw.lat(),
            raw.lon(),
            speed,
            raw.ignition(),
            raw.signals(),
            raw.sensors());
    signals(s, p.t(), p.signals());
    if (p.t() >= s.noFixAt) {
      s.noFixAt = Long.MIN_VALUE;
    }
    long prevT = s.lastT;
    boolean gap = prevT != Long.MIN_VALUE && p.t() - prevT > GAP_MS;
    if (speed != null) {
      s.speed = speed;
    } else if (gap) {
      s.speed = null;
    }
    if (p.ignition() != null) {
      s.ignition = p.ignition();
    }
    Spot stop = s.stop;
    boolean moved =
        stop != null
            && ((speed != null && speed >= MOVE_FROM_KMH)
                || Zone.between(stop.lat(), stop.lon(), p.lat(), p.lon()) > STOP_RADIUS_M);
    if (moved) {
      s.stop = null;
    }
    if (s.stop == null && speed != null && speed < STOP_BELOW_KMH) {
      s.stop = new Spot(p.t(), p.lat(), p.lon());
    }
    boolean longGap = prevT != Long.MIN_VALUE && p.t() - prevT > MOVE_GAP_MS;
    motion(s, p, longGap);

    Set<UUID> known = new HashSet<>();
    for (Rule rule : rules) {
      known.add(rule.id);
      if (!rule.ready || rule.offline != null) {
        continue;
      }
      RuleState r = state(s, rule, p.t(), out);
      if (rule.usesMove && longGap) {
        close(r, rule, prevT, out);
      }
      if (rule.usesSpeed && gap) {
        close(r, rule, prevT, out);
      }
      // «Аль нэг» нөхцөлтэй дүрэмд бусад нөхцөл нь үргэлжилж болно; «бүгд» бол энэ зогсолт дууссан.
      if (rule.usesStop && moved && (rule.matchAll || rule.conditions.size() == 1)) {
        close(r, rule, p.t(), out);
      }
      if (rule.usesZone) {
        zone(r, rule, p);
      }
      measure(r, rule, Math.max(prevT, s.lastSignalT), p.t(), p.sensors(), out);
      apply(s, r, rule, tenant, unit, p, out);
    }
    // Унтраасан, архивласан, хүрээнээс нь гарсан дүрэм.
    s.rules
        .entrySet()
        .removeIf(e -> {
          if (known.contains(e.getKey())) {
            return false;
          }
          end(e.getValue(), p.t(), out);
          return true;
        });
    s.lastT = p.t();
    return true;
  }

  /**
   * Хүчинтэй байршилгүй бичлэг: зөвхөн SOS, тэжээл, мэдрэгч, GPS дохио. Байрлал нь сүүлийн
   * мэдэгдсэн.
   *
   * @param ignition мэдээлэлгүй бол null: өмнөх утга хэвээр
   * @param noFix GPS дохиогүйгээс байршилгүй ({@code QualityFilter.lostFix})
   * @return false — хуучин бичлэг
   */
  static boolean signal(
      UnitState s,
      String tenant,
      String unit,
      long t,
      long serverT,
      @Nullable Boolean ignition,
      boolean noFix,
      Signals signals,
      Sensors sensors,
      List<Rule> rules,
      Consumer<AlertEvent> out) {
    long prevT = Math.max(s.lastT, s.lastSignalT);
    if (t <= Math.max(s.lastT, s.lastSignalT)) {
      Spot at = new Spot(t, Double.NaN, Double.NaN);
      urgent(s, tenant, unit, at, serverT, signals, rules, out);
      return false;
    }
    signals(s, t, signals);
    s.lastSignalT = t;
    if (ignition != null) {
      s.ignition = ignition;
      s.ignitionWorks |= ignition;
    }
    if (noFix && s.noFixAt == Long.MIN_VALUE) {
      s.noFixAt = t;
    }
    Spot at = s.last;
    Point p =
        new Point(
            t,
            serverT,
            at == null ? Double.NaN : at.lat(),
            at == null ? Double.NaN : at.lon(),
            null,
            null,
            signals,
            sensors);
    for (Rule rule : rules) {
      if (rule.ready && rule.usesSignals) {
        RuleState r = state(s, rule, t, out);
        measure(r, rule, prevT, t, sensors, out);
        apply(s, r, rule, tenant, unit, p, out);
      }
    }
    return true;
  }

  /**
   * Шинэ биш бичлэгийн дохио. Олон төхөөрөмж дохиогоо сүүлийн байршилтайгаа ижил секундээр
   * илгээдэг; сүлжээгүй байхад дарсан SOS нь шинэ бичлэгийн дараа ирж болно. Аль нь ч алдагдах
   * ёсгүй.
   */
  private static void urgent(
      UnitState s,
      String tenant,
      String unit,
      Spot at,
      long serverT,
      Signals g,
      List<Rule> rules,
      Consumer<AlertEvent> out) {
    long now = Math.max(s.lastT, s.lastSignalT);
    boolean current = at.t() == now;
    boolean freshSos = g.sos() && now - at.t() < SOS_HOLD_MS;
    if (freshSos || (current && (g.cut() || g.restored()))) {
      if (freshSos) {
        s.sosAt = Math.max(s.sosAt, at.t());
      }
      // Хуучин бичлэгийн тэжээл одоогийн төлөвийг хэлэхгүй.
      if (current && (g.cut() || g.restored())) {
        s.cutAt = g.cut() ? now : Long.MIN_VALUE;
      }
      Spot last = s.last;
      Point p =
          new Point(
              now,
              serverT,
              last == null ? Double.NaN : last.lat(),
              last == null ? Double.NaN : last.lon(),
              null,
              null,
              g,
              Sensors.ABSENT);
      for (Rule rule : rules) {
        if (rule.ready && rule.usesSignals) {
          apply(s, state(s, rule, now, out), rule, tenant, unit, p, out);
        }
      }
    }
    if (!g.sos() || freshSos) {
      return;
    }
    // Өнгөрсөн SOS: одоогийн төлөвт хамаагүй, өөрийн цагаараа тусдаа бүртгэгдэнэ.
    boolean repeat = near(at.t(), s.sosAt) || near(at.t(), s.oldSosAt);
    s.oldSosAt = at.t();
    if (repeat) {
      return;
    }
    for (Rule rule : rules) {
      boolean alone = rule.conditions.size() == 1 || !rule.matchAll;
      if (rule.ready
          && alone
          && rule.conditions.stream().anyMatch(Rule.Condition.Sos.class::isInstance)
          && rule.schedule.contains(at.t())) {
        RuleState r = new RuleState(rule.logicHash, true);
        boolean late = serverT - at.t() > LATE_MS;
        open(r, rule, tenant, unit, at, at.t(), serverT, late, out);
        end(r, at.t(), out);
      }
    }
  }

  private static boolean near(long t, long other) {
    return other != Long.MIN_VALUE && Math.abs(t - other) < SOS_HOLD_MS;
  }

  /** Аливаа бичлэг ирлээ: холболт сэргэсэн. */
  static void connected(UnitState s, long serverT, List<Rule> rules, Consumer<AlertEvent> out) {
    s.lastSeen = Math.max(s.lastSeen, serverT);
    for (Rule rule : rules) {
      RuleState r = rule.offline == null ? null : s.rules.get(rule.id);
      if (r != null && r.open != null) {
        close(r, rule, s.lastSeen, out);
      }
    }
  }

  /** Энэ чимээгүй хугацааг аль хэдийн мэдэгдсэн. */
  static boolean announced(UnitState s, List<Rule> offlineRules) {
    for (Rule rule : offlineRules) {
      RuleState r = s.rules.get(rule.id);
      if (r != null && r.open != null) {
        return true;
      }
    }
    return false;
  }

  static boolean wasMoving(UnitState s) {
    return s.speed != null && s.speed >= MOVE_FROM_KMH;
  }

  /**
   * Мэдээлэл ирэхгүй байгааг хугацаагаар шалгана.
   *
   * @param hold сүүлийн мэдээний цагаар: манай талын гэмтэл байж болзошгүй тул хүлээх эсэх
   * @return төлөв өөрчлөгдсөн
   */
  static boolean silent(
      UnitState s,
      String unit,
      long now,
      List<Rule> rules,
      LongPredicate hold,
      Consumer<AlertEvent> out) {
    if (s.lastSeen == Long.MIN_VALUE) {
      return false;
    }
    boolean changed = false;
    for (Rule rule : rules) {
      Rule.Condition.Offline c = rule.offline;
      if (c == null) {
        continue;
      }
      RuleState known = s.rules.get(rule.id);
      long fired = s.lastSeen + (wasMoving(s) ? c.movingMs() : c.stoppedMs());
      if (known != null) {
        fired = Math.max(fired, known.cooldownUntil);
      }
      if (now < fired
          || (known != null && known.logicHash == rule.logicHash && known.open != null)
          || hold.test(s.lastSeen)) {
        continue;
      }
      RuleState r = state(s, rule, now, out);
      long lastT = Math.max(s.lastT, s.lastSignalT);
      long started = lastT == Long.MIN_VALUE ? s.lastSeen : Math.min(lastT, s.lastSeen);
      Spot at = s.last;
      Spot since =
          at == null
              ? new Spot(started, Double.NaN, Double.NaN)
              : new Spot(started, at.lat(), at.lon());
      open(r, rule, s.tenant, unit, since, fired, now, now - fired > LATE_MS, out);
      changed = true;
    }
    return changed;
  }

  private static RuleState state(UnitState s, Rule rule, long t, Consumer<AlertEvent> out) {
    RuleState r = s.rules.get(rule.id);
    if (r == null || r.logicHash != rule.logicHash) {
      if (r != null) {
        end(r, t, out);
      }
      r = new RuleState(rule.logicHash, rule.armedFromStart);
      s.rules.put(rule.id, r);
    }
    if (r.sensors.length != rule.sensors.size()) {
      r.sensors = new Measured[rule.sensors.size()];
      r.worst = new Worst[rule.sensors.size()];
    }
    return r;
  }

  /**
   * Мэдрэгчийн утгыг шинэчилнэ.
   *
   * @param prevT өмнөх бичлэгийн цаг (байршилгүй нь ч)
   */
  private static void measure(
      RuleState r, Rule rule, long prevT, long t, Sensors sensors, Consumer<AlertEvent> out) {
    if (rule.sensors.isEmpty()) {
      return;
    }
    if (prevT != Long.MIN_VALUE && t - prevT > SENSOR_HOLD_MS) {
      close(r, rule, prevT, out);
      Arrays.fill(r.sensors, null);
    }
    for (Rule.Condition.Sensor c : rule.sensors) {
      Sensor.Reading x = sensors.read(c.name());
      Measured old = r.sensors[c.slot()];
      if (x != null && (old == null || t > old.t())) {
        r.sensors[c.slot()] = new Measured(t, x.value());
      }
    }
  }

  /** Хязгаар давсан мэдрэгч бүрийн хамгийн их хазайсан утга, анхааруулгад харуулахад. */
  private static void worst(RuleState r, Rule rule, Point p) {
    for (Rule.Condition.Sensor c : rule.sensors) {
      Measured m = r.sensors[c.slot()];
      if (m == null || m.value() == null || !beyond(c, m, p.t())) {
        continue;
      }
      double v = m.value();
      Worst old = r.worst[c.slot()];
      if (old == null || (c.above() ? v > old.value() : v < old.value())) {
        r.worst[c.slot()] = new Worst(p.sensors().label(c.name()), c.above(), c.limit(), v);
      }
    }
  }

  private static void addWorst(AlertEvent.Builder e, RuleState r) {
    e.clearSensors();
    for (Worst w : r.worst) {
      if (w != null) {
        e.addSensors(
            AlertSensor.newBuilder()
                .setName(w.label().name())
                .setKind(w.label().kind())
                .setUnit(w.label().unit())
                .setOp(w.above() ? "above" : "below")
                .setLimit(w.limit())
                .setValue(w.value()));
      }
    }
  }

  private static boolean beyond(Rule.Condition.Sensor c, @Nullable Measured m, long t) {
    if (m == null || m.value() == null || t - m.t() > SENSOR_HOLD_MS) {
      return false;
    }
    return c.above() ? m.value() > c.limit() : m.value() < c.limit();
  }

  private static void signals(UnitState s, long t, Signals g) {
    if (g.sos()) {
      s.sosAt = Math.max(s.sosAt, t);
    }
    if (t < s.lastSignalT) {
      return;
    }
    Double power = g.power();
    if (g.restored() || (power != null && power >= POWER_MIN_V)) {
      s.cutAt = Long.MIN_VALUE;
    }
    if (g.cut()) {
      s.cutAt = t;
    }
    if (power != null) {
      s.powerLow = power < POWER_MIN_V;
      s.powerWorks |= !s.powerLow;
    }
  }

  private static void motion(UnitState s, Point p, boolean longGap) {
    s.last = new Spot(p.t(), p.lat(), p.lon());
    s.ignitionWorks |= Boolean.TRUE.equals(s.ignition);
    long still = s.stop == null ? 0 : p.t() - s.stop.t();
    if (longGap) {
      s.moving = false;
    }
    if (p.speed() != null && p.speed() >= MOVE_FROM_KMH) {
      s.moving = true;
    } else if (still >= MOVE_ENDS_MS) {
      s.moving = false;
    }
    Spot park = s.park;
    if (!Boolean.FALSE.equals(s.ignition) || !s.ignitionWorks) {
      s.park = null;
      s.tow = false;
    } else if (park == null || (s.tow && still >= TOW_ENDS_MS)) {
      s.park = s.last;
      s.tow = false;
    } else if (!s.tow && Zone.between(park.lat(), park.lon(), p.lat(), p.lon()) > TOW_M) {
      // Мэдээлэлгүй байхад шилжсэн бол өөрөө явсан байж болно: шинэ байрлалаас эхэлнэ.
      if (longGap) {
        s.park = s.last;
      } else {
        s.tow = true;
      }
    }
  }

  private static void zone(RuleState r, Rule rule, Point p) {
    double d = rule.zones.distanceM(p.lat(), p.lon());
    if (d <= 0) {
      r.inZone = true;
    } else if (d > ZoneIndex.BUFFER_M) {
      r.inZone = false;
    }
  }

  private static boolean within(long t, long since, long hold) {
    return since != Long.MIN_VALUE && t - since < hold;
  }

  private static void apply(
      UnitState s,
      RuleState r,
      Rule rule,
      String tenant,
      String unit,
      Point p,
      Consumer<AlertEvent> out) {
    boolean met = rule.matchAll;
    for (Rule.Condition c : rule.conditions) {
      if (holds(c, s, r, p.t()) != rule.matchAll) {
        met = !rule.matchAll;
        break;
      }
    }
    if (!met || !rule.schedule.contains(p.t())) {
      r.armed |= !met;
      close(r, rule, p.t(), out);
      return;
    }
    if (!r.armed) {
      return;
    }
    Spot since = r.since;
    if (since == null) {
      since = new Spot(p.t(), p.lat(), p.lon());
      r.since = since;
    }
    if (p.speed() != null) {
      r.max = r.max == null ? p.speed() : Math.max(r.max, p.speed());
    }
    worst(r, rule, p);
    long due = Math.max(since.t() + rule.minDurationMs, r.cooldownUntil);
    if (r.open == null && p.t() >= due) {
      open(r, rule, tenant, unit, since, due, p.serverT(), p.serverT() - p.t() > LATE_MS, out);
    }
  }

  private static void open(
      RuleState r,
      Rule rule,
      String tenant,
      String unit,
      Spot since,
      long fired,
      long serverT,
      boolean late,
      Consumer<AlertEvent> out) {
    // Дүрмийг унтрааж асаахад машин чимээгүй хэвээр бол эхэлсэн цаг нь ижил: шинэ анхааруулга гэж
    // ялгана.
    long seed = rule.offline == null ? since.t() : since.t() ^ ((long) rule.logicHash << 32);
    AlertEvent.Builder e =
        AlertEvent.newBuilder()
            .setTenantId(tenant)
            .setAlertId(alertId(rule.id, unit, seed))
            .setRuleId(rule.id.toString())
            .setRuleVersion(rule.version)
            .setRuleName(rule.name)
            .setSeverity(rule.severity)
            .setUnitId(unit)
            .setStartedAt(ts(since.t()))
            .setFiredAt(ts(fired))
            .setLate(late)
            .setServerTime(ts(serverT));
    if (!since.unknown()) {
      e.setLatitude(since.lat()).setLongitude(since.lon());
    }
    if (r.max != null) {
      e.setMaxSpeedKmh(r.max);
    }
    addWorst(e, r);
    AlertEvent event = e.build();
    r.open = event.toByteArray();
    out.accept(event);
  }

  private static boolean holds(Rule.Condition c, UnitState s, RuleState r, long t) {
    return switch (c) {
      case Rule.Condition.Speed v ->
          s.speed != null && s.speed > v.overKmh() - (r.open != null ? SPEED_HYSTERESIS_KMH : 0);
      case Rule.Condition.Geofence v -> r.inZone == v.inside();
      case Rule.Condition.Stopped v -> s.stop != null;
      case Rule.Condition.Ignition v -> s.ignition != null && s.ignition == v.on();
      case Rule.Condition.Moving v -> s.moving;
      case Rule.Condition.Towing v -> s.tow;
      case Rule.Condition.PowerCut v ->
          (s.powerWorks && s.powerLow) || within(t, s.cutAt, CUT_HOLD_MS);
      case Rule.Condition.Sos v -> within(t, s.sosAt, SOS_HOLD_MS);
      case Rule.Condition.GpsLost v -> s.noFixAt != Long.MIN_VALUE;
      case Rule.Condition.Sensor v -> beyond(v, r.sensors[v.slot()], t);
      case Rule.Condition.Offline v -> false;
    };
  }

  private static void close(RuleState r, Rule rule, long t, Consumer<AlertEvent> out) {
    if (r.open != null) {
      end(r, t, out);
      r.cooldownUntil = t + rule.cooldownMs;
    }
    r.since = null;
    r.max = null;
    Arrays.fill(r.worst, null);
  }

  private static void end(RuleState r, long t, Consumer<AlertEvent> out) {
    byte[] open = r.open;
    if (open == null) {
      return;
    }
    r.open = null;
    try {
      AlertEvent.Builder e = AlertEvent.newBuilder().mergeFrom(open).setEndedAt(ts(t));
      if (r.max != null) {
        e.setMaxSpeedKmh(r.max);
      }
      addWorst(e, r);
      out.accept(e.build());
    } catch (InvalidProtocolBufferException e) {
      throw new IllegalStateException("төлөвт хадгалсан анхааруулга эвдэрсэн", e);
    }
  }

  /** Дүрэм, машин, эхэлсэн цагаас: дахин тооцоход, дахин илгээхэд ижил ({@code UUID} v3). */
  static String alertId(UUID rule, String unit, long startedMs) {
    byte[] u = unit.getBytes(StandardCharsets.UTF_8);
    return UUID.nameUUIDFromBytes(
            ByteBuffer.allocate(24 + u.length)
                .putLong(rule.getMostSignificantBits())
                .putLong(rule.getLeastSignificantBits())
                .putLong(startedMs)
                .put(u)
                .array())
        .toString();
  }

  static Timestamp ts(long ms) {
    return Timestamp.newBuilder()
        .setSeconds(Math.floorDiv(ms, 1000))
        .setNanos((int) Math.floorMod(ms, 1000L) * 1_000_000)
        .build();
  }
}
