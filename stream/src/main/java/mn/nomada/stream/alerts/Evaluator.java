package mn.nomada.stream.alerts;

import com.google.protobuf.InvalidProtocolBufferException;
import com.google.protobuf.Timestamp;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import mn.nomada.schemas.alert.v1.AlertEvent;
import mn.nomada.stream.alerts.UnitState.RuleState;
import mn.nomada.stream.alerts.UnitState.Spot;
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
      @Nullable Boolean ignition) {}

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
      return false;
    }
    // Хурд Float32-оор хадгалагддаг: яг 80 км/ц нь 80.00003 болж ирдэг тул 0.1 хүртэл тоймлоно.
    Double speed = raw.speed() == null ? null : Math.round(raw.speed() * 10) / 10.0;
    Point p = new Point(raw.t(), raw.serverT(), raw.lat(), raw.lon(), speed, raw.ignition());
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

    Set<UUID> known = new HashSet<>();
    for (Rule rule : rules) {
      known.add(rule.id);
      if (!rule.ready) {
        continue;
      }
      RuleState r = s.rules.get(rule.id);
      if (r == null || r.logicHash != rule.logicHash) {
        if (r != null) {
          end(r, p.t(), out);
        }
        r = new RuleState(rule.logicHash, rule.armedFromStart);
        s.rules.put(rule.id, r);
      }
      if (rule.usesSpeed && gap) {
        close(r, rule, prevT, out);
      }
      // «Аль нэг» нөхцөлтэй дүрэмд бусад нөхцөл нь үргэлжилж болно; «бүгд» бол энэ зогсолт дууссан.
      if (rule.usesStop && moved && (rule.matchAll || rule.conditions.size() == 1)) {
        close(r, rule, p.t(), out);
      }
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

  private static void apply(
      UnitState s,
      RuleState r,
      Rule rule,
      String tenant,
      String unit,
      Point p,
      Consumer<AlertEvent> out) {
    if (rule.usesZone) {
      double d = rule.zones.distanceM(p.lat(), p.lon());
      if (d <= 0) {
        r.inZone = true;
      } else if (d > ZoneIndex.BUFFER_M) {
        r.inZone = false;
      }
    }
    boolean met = rule.matchAll;
    for (Rule.Condition c : rule.conditions) {
      if (holds(c, s, r) != rule.matchAll) {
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
    long due = Math.max(since.t() + rule.minDurationMs, r.cooldownUntil);
    if (r.open == null && p.t() >= due) {
      AlertEvent.Builder e =
          AlertEvent.newBuilder()
              .setTenantId(tenant)
              .setAlertId(alertId(rule.id, unit, since.t()))
              .setRuleId(rule.id.toString())
              .setRuleVersion(rule.version)
              .setRuleName(rule.name)
              .setSeverity(rule.severity)
              .setUnitId(unit)
              .setStartedAt(ts(since.t()))
              .setFiredAt(ts(due))
              .setLatitude(since.lat())
              .setLongitude(since.lon())
              .setLate(p.serverT() - p.t() > LATE_MS)
              .setServerTime(ts(p.serverT()));
      if (r.max != null) {
        e.setMaxSpeedKmh(r.max);
      }
      AlertEvent event = e.build();
      r.open = event.toByteArray();
      out.accept(event);
    }
  }

  private static boolean holds(Rule.Condition c, UnitState s, RuleState r) {
    return switch (c) {
      case Rule.Condition.Speed v ->
          s.speed != null && s.speed > v.overKmh() - (r.open != null ? SPEED_HYSTERESIS_KMH : 0);
      case Rule.Condition.Geofence v -> r.inZone == v.inside();
      case Rule.Condition.Stopped v -> s.stop != null;
      case Rule.Condition.Ignition v -> s.ignition != null && s.ignition == v.on();
    };
  }

  private static void close(RuleState r, Rule rule, long t, Consumer<AlertEvent> out) {
    if (r.open != null) {
      end(r, t, out);
      r.cooldownUntil = t + rule.cooldownMs;
    }
    r.since = null;
    r.max = null;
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
