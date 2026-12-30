package mn.nomada.stream.alerts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;

/** Геозоны зай. Жишээг API-ийн {@code zones.ts}-тэй хуваалцана: хоёр тал ижил хариу өгөх ёстой. */
class ZoneTest {

  private static final ObjectMapper JSON = new ObjectMapper();
  private static final double M_PER_DEG = Math.toRadians(1) * 6_371_000;
  private static final double CELL = 0.05;

  private static JsonNode shared() throws IOException {
    return JSON.readTree(Path.of("../schemas/alert-rules/zones.json").toFile());
  }

  @TestFactory
  Stream<DynamicTest> sharedDistances() throws IOException {
    JsonNode file = shared();
    double within = file.path("within_m").asDouble();
    List<DynamicTest> tests = new ArrayList<>();
    for (JsonNode c : file.path("cases")) {
      String shape = c.path("zone").asText();
      tests.add(
          DynamicTest.dynamicTest(
              shape + ": " + c.path("name").asText(),
              () -> {
                Zone zone = Zone.parse(file.path("zones").path(shape));
                double lat = c.path("lat").asDouble();
                double lon = c.path("lon").asDouble();
                double got = zone.distanceM(lat, lon, within);
                if (c.path("m").isNull()) {
                  assertEquals(Double.POSITIVE_INFINITY, got);
                } else {
                  double m = c.path("m").asDouble();
                  assertEquals(m, got, m == 0 ? 0 : Math.max(0.5, m * 0.01));
                }
                // Нүдээр шүүсэн ч ойр зай ижил, хол зай ойр болохгүй.
                double indexed = new ZoneIndex(List.of(zone)).distanceM(lat, lon);
                if (got <= ZoneIndex.BUFFER_M) {
                  assertEquals(got, indexed);
                } else {
                  assertTrue(indexed > ZoneIndex.BUFFER_M);
                }
              }));
    }
    assertTrue(tests.size() > 30);
    return tests.stream();
  }

  private static Zone circle(double lat, double lon, double radius) {
    return Zone.parse(
        JSON.createObjectNode()
            .put("kind", "circle")
            .put("radius_m", radius)
            .set(
                "geometry",
                JSON.createObjectNode()
                    .put("type", "Point")
                    .set("coordinates", JSON.createArrayNode().add(lon).add(lat))));
  }

  @Test
  void unknownOrEmptyShapeIsRejected() {
    for (String bad :
        List.of(
            "{\"kind\":\"circle\",\"geometry\":{\"type\":\"GeometryCollection\",\"coordinates\":[1,2]}}",
            "{\"kind\":\"star\",\"geometry\":{\"type\":\"Point\",\"coordinates\":[106.9,47.9]}}",
            "{\"kind\":\"polygon\",\"geometry\":{\"type\":\"Polygon\",\"coordinates\":[]}}")) {
      assertThrows(IllegalArgumentException.class, () -> Zone.parse(JSON.readTree(bad)), bad);
    }
  }

  /** Нүд геозоны тэлсэн хайрцагт хүрч байвал л ойр: дөрвөн талд нь 5 м дотор, гадна. */
  @Test
  void cellFilterIsTightOnEverySide() {
    double lat = 47.925;
    double lon = 106.925;
    Zone z = circle(lat, lon, 100);
    double pad = 150 * 1.05;
    // Нүд нь төвтэй ижил өргөрөгт: уртрагийн градусыг нүдний хойд ирмэгээр тооцно.
    double kx = Math.cos(Math.toRadians(47.95)) * M_PER_DEG;
    for (int sign : new int[] {-1, 1}) {
      double in = (pad - 5) / kx;
      double out = (pad + 5) / kx;
      double west = sign > 0 ? lon + in : lon - in - CELL;
      double farWest = sign > 0 ? lon + out : lon - out - CELL;
      assertTrue(z.near(west, 47.9, CELL, 50));
      assertFalse(z.near(farWest, 47.9, CELL, 50));

      double inLat = (pad - 5) / M_PER_DEG;
      double outLat = (pad + 5) / M_PER_DEG;
      assertTrue(z.near(106.9, sign > 0 ? lat + inLat : lat - inLat - CELL, CELL, 50));
      assertFalse(z.near(106.9, sign > 0 ? lat + outLat : lat - outLat - CELL, CELL, 50));
    }
  }

  /** Санасан нүд өөр газрын хариу болохгүй; хамгийн ойрын геозоныг авна. */
  @Test
  void indexAgreesWithEveryZoneAcrossCells() {
    List<Zone> zones = new ArrayList<>();
    for (int i = 0; i < 40; i++) {
      zones.add(circle(47.8 + (i * 37 % 40) * 0.007, 106.7 + (i * 17 % 40) * 0.011, 60 + i * 20));
    }
    ZoneIndex index = new ZoneIndex(zones);
    int inside = 0;
    int close = 0;
    for (int round = 0; round < 2; round++) {
      for (double lat = 47.79; lat < 48.09; lat += 0.0031) {
        for (double lon = 106.69; lon < 107.15; lon += 0.0043) {
          double want = Double.POSITIVE_INFINITY;
          for (Zone z : zones) {
            want = Math.min(want, z.distanceM(lat, lon, ZoneIndex.BUFFER_M));
          }
          double got = index.distanceM(lat, lon);
          if (want <= ZoneIndex.BUFFER_M) {
            assertEquals(want, got);
          } else {
            assertTrue(got > ZoneIndex.BUFFER_M);
          }
          inside += want == 0 ? 1 : 0;
          close += want > 0 && want <= ZoneIndex.BUFFER_M ? 1 : 0;
        }
      }
    }
    assertTrue(inside > 100 && close > 20, inside + ", " + close);
    assertFalse(index.isEmpty());
    assertTrue(new ZoneIndex(List.of()).isEmpty());
    assertEquals(Double.POSITIVE_INFINITY, new ZoneIndex(List.of()).distanceM(47.9, 106.9));
  }

  @Test
  void betweenIsMetres() {
    assertEquals(0, Zone.between(47.9, 106.9, 47.9, 106.9));
    assertEquals(M_PER_DEG / 100, Zone.between(47.9, 106.9, 47.91, 106.9), 0.01);
    // 60° өргөрөгт уртрагийн градус тал болно.
    assertEquals(M_PER_DEG / 200, Zone.between(60, 25, 60, 25.01), 0.01);
    // Хоёр цэгийн дундаж өргөрөг: 50°, 70°-ын дунд 60°.
    double x = M_PER_DEG / 2;
    assertEquals(Math.hypot(x, 20 * M_PER_DEG), Zone.between(50, 25, 70, 26), 1);
    assertEquals(Zone.between(47.8, 106.9, 48, 107), Zone.between(48, 107, 47.8, 106.9), 1e-6);
  }

  /** Олон газраар явсан ч санах ойд хязгааргүй нүд хуримтлуулахгүй. */
  @Test
  void cachedCellsAreBounded() {
    ZoneIndex index = new ZoneIndex(List.of(circle(47.9, 106.9, 100)));
    for (int row = 0; row < 50; row++) {
      for (int column = 0; column < 200; column++) {
        index.distanceM(-80 + (row + 0.5) * CELL, -170 + (column + 0.5) * CELL);
      }
    }
    assertEquals(10_000, index.cachedCells());
    assertEquals(0, index.distanceM(47.9, 106.9));
    assertEquals(1, index.cachedCells());
  }
}
