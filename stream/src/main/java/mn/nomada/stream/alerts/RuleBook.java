package mn.nomada.stream.alerts;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.google.protobuf.InvalidProtocolBufferException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import mn.nomada.schemas.alert.v1.AlertRule;
import mn.nomada.schemas.alert.v1.Geofence;
import mn.nomada.schemas.unit.v1.UnitGroups;
import mn.nomada.stream.CompactedLoader;
import mn.nomada.stream.Topics;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Идэвхтэй дүрэм, геозон, машины бүлгийн бүтэн хуулбар (ADR-0019 §2). Нэг thread ({@link
 * mn.nomada.stream.CompactedLoader}) бичиж, stream thread-ууд {@link #rulesFor}-оор уншина.
 *
 * <p>Kafka-тай холбоо тасраад эхнээс дахин уншихад шинэ хуулбарыг тусад нь бүрдүүлж байж солино:
 * compacted topic-ийн хуучин бичлэгээр хаагдсан дүрэм түр сэргэхгүй, хуучин хуулбар ажилласаар.
 */
public final class RuleBook {

  private static final Logger LOG = LoggerFactory.getLogger(RuleBook.class);
  private static final ObjectMapper JSON = new ObjectMapper();

  /** Машины бүлгүүд (өвөг хамт), асаалтын мэдрэгчгүй эсэх. */
  record Unit(String tenant, List<String> groups, boolean noIgnition) {}

  private record TenantZone(String tenant, Zone zone) {}

  /** Нэг бүтэн хуулбар. {@code apply} — зөвхөн loader thread. */
  final class Copy implements CompactedLoader.Copy {
    private final Map<String, AlertRule> rules = new HashMap<>();
    private final Map<String, TenantZone> zones = new HashMap<>();
    private final Set<String> dirty = new HashSet<>();
    private final Map<String, Unit> units = new ConcurrentHashMap<>();
    private final Map<String, List<Rule>> byTenant = new ConcurrentHashMap<>();

    /**
     * Нэг бичлэг; {@code value == null} — tombstone. Дүрмийг {@link #compile} хүртэл сольдоггүй.
     */
    @Override
    public void apply(String topic, String key, byte @Nullable [] value) {
      String id = key.toLowerCase(Locale.ROOT);
      try {
        switch (topic) {
          case Topics.ALERT_RULES -> {
            AlertRule old =
                value == null ? rules.remove(id) : rules.put(id, AlertRule.parseFrom(value));
            touch(old == null ? null : old.getTenantId());
            AlertRule now = rules.get(id);
            touch(now == null ? null : now.getTenantId());
          }
          case Topics.GEOFENCES -> {
            TenantZone old = zones.remove(id);
            touch(old == null ? null : old.tenant());
            if (value != null) {
              Geofence g = Geofence.parseFrom(value);
              touch(g.getTenantId());
              zones.put(
                  id, new TenantZone(g.getTenantId(), Zone.parse(JSON.readTree(g.getShapeJson()))));
            }
          }
          case Topics.UNIT_GROUPS -> {
            if (value == null) {
              units.remove(id);
            } else {
              UnitGroups u = UnitGroups.parseFrom(value);
              units.put(
                  id,
                  new Unit(
                      u.getTenantId(), List.copyOf(u.getGroupIdsList()), u.getIgnitionDisabled()));
            }
          }
          default -> throw new IllegalArgumentException(topic);
        }
      } catch (InvalidProtocolBufferException
          | JsonProcessingException
          | IllegalArgumentException e) {
        // Геозон: хасагдсан хэвээр → түүнийг ашигладаг дүрэм түр зогсоно (Rule.ready), худал
        // «гарсан» мэдэгдэхгүй.
        LOG.error("{}: {} бичлэг эвдэрсэн — алгаслаа: {}", topic, id, e.toString());
      }
    }

    private void touch(@Nullable String tenant) {
      if (tenant != null) {
        dirty.add(tenant);
      }
    }

    /** Өөрчлөгдсөн байгууллагуудын дүрмийг дахин бэлдэнэ. */
    @Override
    public void compile() {
      if (dirty.isEmpty()) {
        return;
      }
      Map<String, List<Rule>> next = new HashMap<>();
      for (AlertRule r : rules.values()) {
        if (!dirty.contains(r.getTenantId())) {
          continue;
        }
        List<Zone> shapes = new ArrayList<>();
        for (String id : r.getGeofenceIdsList()) {
          TenantZone z = zones.get(id);
          if (z != null && z.tenant().equals(r.getTenantId())) {
            shapes.add(z.zone());
          }
        }
        try {
          next.computeIfAbsent(r.getTenantId(), k -> new ArrayList<>())
              .add(Rule.compile(r, shapes, shapes.size() == r.getGeofenceIdsCount()));
        } catch (IllegalArgumentException e) {
          LOG.error(
              "alert.rules: {} дүрмийг ойлгосонгүй — ажиллахгүй: {}", r.getRuleId(), e.toString());
        }
      }
      for (String tenant : dirty) {
        List<Rule> list = next.get(tenant);
        if (list == null) {
          byTenant.remove(tenant);
        } else {
          byTenant.put(tenant, List.copyOf(list));
        }
      }
      dirty.clear();
    }

    @Override
    public void install() {
      current = this;
    }

    @Override
    public String toString() {
      int count = byTenant.values().stream().mapToInt(List::size).sum();
      return count + " дүрэм, " + zones.size() + " геозон ачааллаа";
    }
  }

  private volatile @Nullable Copy current;

  /** Анхны бүрэн ачаалал дууссан эсэх; үүнээс өмнө тооцож эхлэхгүй. */
  public boolean ready() {
    return current != null;
  }

  /** Энэ номын уншигч: {@code alert.rules}, {@code geofences}, {@code unit.groups}. */
  CompactedLoader loader(String bootstrap) {
    return new CompactedLoader(
        bootstrap,
        "rule-book",
        List.of(Topics.ALERT_RULES, Topics.GEOFENCES, Topics.UNIT_GROUPS),
        Copy::new);
  }

  private Copy copy() {
    Copy c = current;
    if (c == null) {
      throw new IllegalStateException("дүрэм ачаалагдаагүй");
    }
    return c;
  }

  private static @Nullable Unit unit(Copy c, String tenant, String unit) {
    Unit u = c.units.get(unit);
    return u != null && u.tenant().equals(tenant) ? u : null;
  }

  /** Машинд хамаарах дүрмүүд. */
  List<Rule> rulesFor(String tenant, String unit) {
    Copy c = copy();
    List<Rule> all = c.byTenant.get(tenant);
    if (all == null) {
      return List.of();
    }
    Unit u = unit(c, tenant, unit);
    List<String> groups = u == null ? List.of() : u.groups();
    List<Rule> out = new ArrayList<>(all.size());
    for (Rule r : all) {
      if (r.covers(unit, groups)) {
        out.add(r);
      }
    }
    return out;
  }

  /** «Холболт тасрах» дүрэм аль нэг байгууллагад байгаа эсэх. */
  boolean hasOffline() {
    return copy().byTenant.values().stream()
        .anyMatch(l -> l.stream().anyMatch(r -> r.offline != null));
  }

  boolean ignitionDisabled(String tenant, String unit) {
    Unit u = unit(copy(), tenant, unit);
    return u != null && u.noIgnition();
  }
}
