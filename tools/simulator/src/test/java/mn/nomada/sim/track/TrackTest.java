package mn.nomada.sim.track;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

class TrackTest {
  @Test
  void imeiIsFifteenDigitsLuhnValidAndUnique() {
    Set<String> seen = new HashSet<>();
    for (int i = 0; i < 10_000; i++) {
      String imei = Imei.of(100_000_000L, i);
      assertEquals(15, imei.length());
      assertTrue(imei.startsWith("00"), imei);
      assertTrue(Imei.isValid(imei), imei);
      assertTrue(seen.add(imei), "давхардсан: " + imei);
    }
  }

  @Test
  void luhnMatchesKnownImei() {
    // 3GPP TS 23.003-ийн жишээ IMEI 49015420323751 → шалгах орон 8.
    assertTrue(Imei.isValid("490154203237518"));
    assertFalse(Imei.isValid("490154203237517"));
    assertThrows(IllegalArgumentException.class, () -> Imei.of(999_999_999_999L, 1));
  }

  @Test
  void builtInRoutesStayInsideMongoliaAndHaveRealisticLength() {
    for (Route r : Routes.BUILT_IN) {
      assertTrue(r.lengthMeters() > 5_000, r.name() + " " + r.lengthMeters());
      for (double d = -r.lengthMeters(); d < 3 * r.lengthMeters(); d += r.lengthMeters() / 97) {
        Route.Position p = r.at(d);
        assertTrue(p.lat() > 41.5 && p.lat() < 52.2, r.name() + " lat " + p.lat());
        assertTrue(p.lon() > 87.7 && p.lon() < 119.9, r.name() + " lon " + p.lon());
        assertTrue(p.heading() >= 0 && p.heading() < 360);
      }
    }
    Route darkhan =
        Routes.BUILT_IN.stream()
            .filter(r -> r.name().equals("ub-darkhan"))
            .findFirst()
            .orElseThrow();
    // Улаанбаатар–Дархан замаар ~220 км; шулуун цэгүүдээр ойролцоогоор.
    assertTrue(darkhan.lengthMeters() > 180_000 && darkhan.lengthMeters() < 260_000);
  }

  @Test
  void pingPongsAndReversesHeading() {
    Route r = new Route("test", List.of(new double[] {47.0, 106.0}, new double[] {48.0, 106.0}));
    double len = r.lengthMeters();
    assertEquals(111_195, len, 100); // 1° өргөрөг ≈ 111.2 км
    assertEquals(0, r.at(len / 2).heading()); // хойш
    assertEquals(180, r.at(len * 1.5).heading()); // буцахдаа урагш
    assertEquals(r.at(len * 0.25).lat(), r.at(len * 1.75).lat(), 1e-9);
    assertEquals(r.at(10).lat(), r.at(10 + 2 * len).lat(), 1e-9);
  }
}
