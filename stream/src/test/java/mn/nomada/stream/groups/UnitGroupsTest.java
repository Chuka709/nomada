package mn.nomada.stream.groups;

import static mn.nomada.stream.groups.TestUnitGroups.message;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Locale;
import org.junit.jupiter.api.Test;

class UnitGroupsTest {

  private static final String T = "11111111-1111-4111-8111-111111111111";
  private static final String T2 = "22222222-2222-4222-8222-222222222222";
  private static final String U = "aaaaaaaa-0000-4000-8000-000000000001";
  private static final String G1 = "cccccccc-0000-4000-8000-000000000001";
  private static final String G0 = "cccccccc-0000-4000-8000-000000000000";

  @Test
  void notReadyGivesNoGroupsEvenWhenLoaded() {
    UnitGroups g = new UnitGroups();
    g.apply(U, message(T, U, List.of(G1, G0)));
    assertEquals(List.of(), g.groupsOf(T, U), "fail-closed: ачаалж дуусаагүй");
    g.markReady();
    assertEquals(List.of(G1, G0), g.groupsOf(T, U));
    g.markNotReady();
    assertEquals(List.of(), g.groupsOf(T, U));
  }

  @Test
  void tombstoneAndEmptyRemove() {
    UnitGroups g = TestUnitGroups.ready(T, U, List.of(G1));
    g.apply(U, null);
    assertEquals(List.of(), g.groupsOf(T, U));
    g.apply(U, message(T, U, List.of(G1)));
    g.apply(U, message(T, U, List.of()));
    assertEquals(0, g.size());
  }

  @Test
  void tenantMustMatchThePosition() {
    UnitGroups g = TestUnitGroups.ready(T, U, List.of(G1));
    assertEquals(List.of(), g.groupsOf(T2, U), "өөр tenant-ийн байршилд бүлэг өгөхгүй");
    assertEquals(1, g.tenantMismatch.sum());
  }

  @Test
  void caseInsensitiveIds() {
    String upper = U.toUpperCase(Locale.ROOT);
    UnitGroups g = new UnitGroups();
    g.apply(
        upper, message(T.toUpperCase(Locale.ROOT), upper, List.of(G1.toUpperCase(Locale.ROOT))));
    g.markReady();
    assertEquals(List.of(G1), g.groupsOf(T, U));
  }

  @Test
  void invalidRecordDropsPreviousMembership() {
    UnitGroups g = TestUnitGroups.ready(T, U, List.of(G1));
    // Түлхүүр ба unit_id зөрнө — хуучин гишүүнчлэлээр publish хийхгүй.
    g.apply(U, message(T, "aaaaaaaa-0000-4000-8000-000000000002", List.of(G1)));
    assertEquals(List.of(), g.groupsOf(T, U));
    g.apply(U, message(T, U, List.of(G1)));
    g.apply(U, message(T, U, List.of("groups:x")));
    assertEquals(List.of(), g.groupsOf(T, U));
    g.apply(U, message("not-a-uuid", U, List.of(G1)));
    assertEquals(List.of(), g.groupsOf(T, U));
    assertEquals(3, g.invalid.sum());
    assertTrue(g.ready());
  }
}
