package mn.nomada.stream.groups;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.LongAdder;
import mn.nomada.stream.sink.CentrifugoSink;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Машин → бүлгүүд (шууд + бүх өвөг) — {@code unit.groups} topic-ийн санах ойн хуулбар (ADR-0011).
 * Centrifugo sink {@code groups:<tenant>:<group>} суваг руу publish хийхэд ашиглана.
 *
 * <p><b>Fail-closed</b>: topic-ийг эхнээс нь төгсгөл хүртэл уншаагүй байхад ({@link #ready()} =
 * false) бүлгийн суваг руу юу ч илгээхгүй — хагас уншсан map-д хасагдсан гишүүнчлэл (tombstone-оос
 * өмнөх хуучин бичлэг) үлдэж, эрхгүй хэрэглэгчид байршил очиж болно. Бичлэгийн tenant нь байршлын
 * tenant-тай таарахгүй бол бүлэг өгөхгүй.
 */
public final class UnitGroups {

  private static final Logger LOG = LoggerFactory.getLogger(UnitGroups.class);

  /** Нэг машины гишүүнчлэл. Бүх UUID жижиг үсгээр. */
  record Entry(String tenant, List<String> groups) {}

  private final Map<String, Entry> units = new ConcurrentHashMap<>();
  private volatile boolean ready;

  /** Tenant таараагүй (байршил ба бүлгийн бичлэгийн) тоо — 0 байх ёстой. */
  public final LongAdder tenantMismatch = new LongAdder();

  /** Эвдэрсэн/хүчингүй бичлэг — машиныг бүлэггүй болгоно. */
  public final LongAdder invalid = new LongAdder();

  public boolean ready() {
    return ready;
  }

  void markReady() {
    ready = true;
  }

  void markNotReady() {
    ready = false;
  }

  public int size() {
    return units.size();
  }

  /**
   * {@code unit.groups}-ийн нэг бичлэг. {@code value == null} (tombstone) — машин бүлэггүй эсвэл
   * устсан. Хүчингүй бичлэг (түлхүүр ба {@code unit_id} зөрөх, UUID биш) — машиныг хасна
   * (fail-closed: хуучин гишүүнчлэлээр publish хийхгүй).
   */
  void apply(String key, mn.nomada.schemas.unit.v1.@Nullable UnitGroups value) {
    String unit = key.toLowerCase(Locale.ROOT);
    if (value == null) {
      units.remove(unit);
      return;
    }
    String tenant = value.getTenantId().toLowerCase(Locale.ROOT);
    if (!CentrifugoSink.validTenant(tenant)
        || !CentrifugoSink.validTenant(unit)
        || !unit.equals(value.getUnitId().toLowerCase(Locale.ROOT))) {
      invalidate(unit, "tenant/unit");
      return;
    }
    List<String> groups = new ArrayList<>(value.getGroupIdsCount());
    for (String g : value.getGroupIdsList()) {
      if (!CentrifugoSink.validTenant(g)) {
        invalidate(unit, "group_id");
        return;
      }
      groups.add(g.toLowerCase(Locale.ROOT));
    }
    if (groups.isEmpty()) {
      units.remove(unit);
    } else {
      units.put(unit, new Entry(tenant, List.copyOf(groups)));
    }
  }

  void invalidate(String unit, String why) {
    invalid.increment();
    units.remove(unit);
    LOG.warn("unit.groups: хүчингүй бичлэг ({}) — машин {}-ийг бүлэггүй болголоо", why, unit);
  }

  /**
   * Байршлын tenant-д харьяалагдах машины бүлгүүд. Бэлэн биш, машин бүлэггүй эсвэл tenant зөрвөл
   * хоосон.
   */
  public List<String> groupsOf(String tenant, String unit) {
    if (!ready) {
      return List.of();
    }
    Entry e = units.get(unit.toLowerCase(Locale.ROOT));
    if (e == null) {
      return List.of();
    }
    if (!e.tenant().equals(tenant.toLowerCase(Locale.ROOT))) {
      tenantMismatch.increment();
      return List.of();
    }
    return e.groups();
  }
}
