package mn.nomada.stream.groups;

import java.util.List;

/** Бусад package-ийн тестэд: бэлэн (ачаалж дууссан) {@link UnitGroups}. */
public final class TestUnitGroups {

  private TestUnitGroups() {}

  /** Хоосон, бэлэн биш (topic уншиж дуусаагүй). */
  public static UnitGroups notReady() {
    return new UnitGroups();
  }

  /** {@code unit} нь {@code tenant}-д, {@code groups}-ийн гишүүн; бэлэн. */
  public static UnitGroups ready(String tenant, String unit, List<String> groups) {
    UnitGroups g = new UnitGroups();
    g.apply(unit, message(tenant, unit, groups));
    g.markReady();
    return g;
  }

  static mn.nomada.schemas.unit.v1.UnitGroups message(
      String tenant, String unit, List<String> groups) {
    return mn.nomada.schemas.unit.v1.UnitGroups.newBuilder()
        .setTenantId(tenant)
        .setUnitId(unit)
        .addAllGroupIds(groups)
        .build();
  }
}
