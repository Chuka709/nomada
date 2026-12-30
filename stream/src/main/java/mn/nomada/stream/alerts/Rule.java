package mn.nomada.stream.alerts;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import mn.nomada.schemas.alert.v1.AlertRule;
import org.jspecify.annotations.Nullable;

/** Тооцоход бэлэн дүрэм. Өөрчлөгдөхгүй, thread-үүд хуваалцана. */
final class Rule {

  /** Нэг нөхцөл ({@code schemas/alert-rules/cases.json}). */
  sealed interface Condition {
    record Speed(double overKmh) implements Condition {}

    record Geofence(boolean inside) implements Condition {}

    record Stopped() implements Condition {}

    record Ignition(boolean on) implements Condition {}

    record Moving() implements Condition {}

    record Towing() implements Condition {}

    record PowerCut() implements Condition {}

    record Sos() implements Condition {}

    record GpsLost() implements Condition {}

    record Offline(long movingMs, long stoppedMs) implements Condition {}

    /**
     * Мэдрэгчийн утга хязгаараас их (эсвэл бага).
     *
     * @param slot {@link UnitState.RuleState#sensors} дахь байр
     * @param name жижиг үсгээр
     */
    record Sensor(int slot, String name, boolean above, double limit) implements Condition {}
  }

  private static final ObjectMapper JSON = new ObjectMapper();

  final UUID id;
  final String tenant;
  final int version;
  final String name;
  final String severity;

  /**
   * Тооцоонд нөлөөлөх хэсгийн hash: нэр, хамрах хүрээ, геозон өөрчлөгдөхөд машины төлөв хэвээр
   * үлдэж, нөхцөл өөрчлөгдвөл эсвэл унтрааж асаавал шинээр эхэлнэ.
   */
  final int logicHash;

  final boolean matchAll;
  final List<Condition> conditions;
  final Schedule schedule;
  final long minDurationMs;
  final long cooldownMs;
  final ZoneIndex zones;

  /**
   * Геозон нь хараахан ирээгүй (эсвэл устсан) бол тооцохгүй: дутуу жагсаалтаар «гарсан» гэж худал
   * мэдэгдэнэ.
   */
  final boolean ready;

  final boolean usesSpeed;
  final boolean usesStop;
  final boolean usesZone;
  final boolean usesMove;
  final List<Condition.Sensor> sensors;

  /** Байршилгүй бичлэгээс ч шалгана. */
  final boolean usesSignals;

  /** Мэдээлэл ирэхгүй болсныг таймераар шалгана; ийм дүрэмд өөр нөхцөл байхгүй. */
  final Condition.@Nullable Offline offline;

  /** Геозон, асаалтын дүрэм нь шилжилт: эхний цэгээс хойш өөрчлөлт хартал мэдэгдэхгүй. */
  final boolean armedFromStart;

  private final boolean allUnits;
  private final Set<String> units;
  private final Set<String> groups;

  private Rule(AlertRule r, JsonNode spec, ZoneIndex zones, boolean zonesComplete) {
    this.id = UUID.fromString(r.getRuleId());
    this.tenant = r.getTenantId();
    this.version = r.getVersion();
    this.name = r.getName();
    this.severity = r.getSeverity();
    this.logicHash = Objects.hash(r.getSpecJson(), r.getTimezone(), r.getLastDisabledVersion());
    String match = spec.path("match").asText();
    if (!match.equals("all") && !match.equals("any")) {
      throw new IllegalArgumentException("match: " + match);
    }
    this.matchAll = match.equals("all");
    this.conditions = conditions(spec.path("conditions"));
    this.schedule = Schedule.parse(spec.path("schedule"), ZoneId.of(r.getTimezone()));
    this.minDurationMs = spec.path("min_duration_s").asLong() * 1000;
    this.cooldownMs = spec.path("cooldown_s").asLong() * 1000;
    this.zones = zones;
    this.usesSpeed = conditions.stream().anyMatch(Condition.Speed.class::isInstance);
    this.usesStop = conditions.stream().anyMatch(Condition.Stopped.class::isInstance);
    this.usesZone = conditions.stream().anyMatch(Condition.Geofence.class::isInstance);
    this.usesMove = conditions.stream().anyMatch(Condition.Moving.class::isInstance);
    this.sensors =
        conditions.stream()
            .filter(Condition.Sensor.class::isInstance)
            .map(Condition.Sensor.class::cast)
            .toList();
    this.usesSignals =
        conditions.stream()
            .anyMatch(c ->
                c instanceof Condition.Sos
                    || c instanceof Condition.PowerCut
                    || c instanceof Condition.GpsLost
                    || c instanceof Condition.Sensor);
    this.offline =
        conditions.stream()
            .filter(Condition.Offline.class::isInstance)
            .map(Condition.Offline.class::cast)
            .findFirst()
            .orElse(null);
    if (offline != null && conditions.size() > 1) {
      throw new IllegalArgumentException("offline нөхцөл ганцаараа байна");
    }
    this.armedFromStart =
        conditions.stream()
            .anyMatch(
                c -> !(c instanceof Condition.Geofence) && !(c instanceof Condition.Ignition));
    this.ready = !usesZone || (zonesComplete && !zones.isEmpty());
    this.allUnits = r.getAllUnits();
    this.units = Set.copyOf(r.getUnitIdsList());
    this.groups = Set.copyOf(r.getUnitGroupIdsList());
  }

  /** Танихгүй, эвдэрсэн дүрэмд {@link IllegalArgumentException}. */
  static Rule compile(AlertRule r, List<Zone> zones, boolean zonesComplete) {
    try {
      return new Rule(r, JSON.readTree(r.getSpecJson()), new ZoneIndex(zones), zonesComplete);
    } catch (JsonProcessingException | java.time.DateTimeException e) {
      throw new IllegalArgumentException(e.getMessage(), e);
    }
  }

  private static List<Condition> conditions(JsonNode nodes) {
    List<Condition> out = new ArrayList<>();
    int sensors = 0;
    for (JsonNode c : nodes) {
      String type = c.path("type").asText();
      out.add(
          switch (type) {
            case "speed" -> new Condition.Speed(c.path("over_kmh").asDouble());
            case "geofence" -> new Condition.Geofence(c.path("state").asText().equals("inside"));
            case "stopped" -> new Condition.Stopped();
            case "ignition" -> new Condition.Ignition(c.path("on").asBoolean());
            case "moving" -> new Condition.Moving();
            case "towing" -> new Condition.Towing();
            case "power_cut" -> new Condition.PowerCut();
            case "sos" -> new Condition.Sos();
            case "gps_lost" -> new Condition.GpsLost();
            case "offline" ->
                new Condition.Offline(
                    c.path("moving_min").asLong() * 60_000,
                    c.path("stopped_min").asLong() * 60_000);
            case "sensor" -> {
              String op = c.path("op").asText();
              if (!op.equals("above") && !op.equals("below")) {
                throw new IllegalArgumentException("op: " + op);
              }
              yield new Condition.Sensor(
                  sensors++,
                  c.path("name").asText().toLowerCase(Locale.ROOT),
                  op.equals("above"),
                  c.path("value").asDouble());
            }
            default -> throw new IllegalArgumentException("нөхцөл: " + type);
          });
    }
    if (out.isEmpty()) {
      throw new IllegalArgumentException("нөхцөлгүй дүрэм");
    }
    return List.copyOf(out);
  }

  boolean covers(String unit, Collection<String> unitGroups) {
    if (allUnits || units.contains(unit)) {
      return true;
    }
    for (String g : unitGroups) {
      if (groups.contains(g)) {
        return true;
      }
    }
    return false;
  }
}
