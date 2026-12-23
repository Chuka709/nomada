package mn.nomada.stream.routes;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;

/** Ирсэн, явсан: хугацаа, хил, дараалал, давхцал, хожуу бичлэг, унтсан төхөөрөмж. */
class StopTrackerTest {

  private static final UUID A = new UUID(1, 1);
  private static final UUID B = new UUID(1, 2);
  private static final double LAT = 47.9;
  private static final double LON = 106.9;

  /** Хойшоо 1 м-т харгалзах өргөрөг. */
  private static final double M = 1 / 111_195.0;

  private UnitProgress state = new UnitProgress();
  private final List<String> events = new ArrayList<>();
  private List<RouteBook.Route> routes = route(stop(A, 0, 200), stop(B, 2000, 200));

  private static RouteBook.Stop stop(UUID id, double northM, double radius) {
    return new RouteBook.Stop(id, LAT + northM * M, LON, radius);
  }

  private static List<RouteBook.Route> route(RouteBook.Stop... stops) {
    return List.of(new RouteBook.Route(new UUID(2, 1), "t", "u", 0, Arrays.asList(stops)));
  }

  /** {@code s} секундэд эхний цэгээс хойш {@code m} метрт. */
  private boolean at(long s, double m, @Nullable Double speed) {
    boolean ok =
        StopTracker.step(
            state,
            new StopTracker.Fix(s * 1000, LAT + m * M, LON, speed),
            routes,
            (r, stop, arrived, t) ->
                events.add((stop.equals(A) ? "A" : "B") + (arrived ? "+" : "-") + t / 1000));
    state = UnitProgress.fromBytes(state.toBytes());
    return ok;
  }

  private void at(long s, double m) {
    var unused = at(s, m, 20.0);
  }

  @Test
  void arrivesAfterTwoMinutesWithEntryTime() {
    at(0, -500);
    at(30, -190);
    at(149, 0);
    assertEquals(List.of(), events);
    at(150, 0);
    assertEquals(List.of("A+30"), events);
    at(400, 230); // хилийн орчим: явсан биш
    at(430, 100);
    at(460, 260);
    at(490, 500);
    assertEquals(List.of("A+30", "A-460"), events);
  }

  @Test
  void drivingThroughIsNotArrival() {
    at(0, -500);
    at(30, -100);
    at(60, 150);
    at(90, 400);
    assertEquals(List.of(), events);
    // Дахин орвол шинээр тоолно.
    at(600, 100);
    at(700, 0);
    assertEquals(List.of(), events);
    at(720, 0);
    assertEquals(List.of("A+600"), events);
  }

  @Test
  void anyOrder() {
    at(0, 2000);
    at(120, 2000);
    at(300, 1000);
    at(400, 0);
    at(520, 0);
    assertEquals(List.of("B+0", "B-300", "A+400"), events);
  }

  @Test
  void returningDoesNotRepeat() {
    at(0, 0);
    at(120, 0);
    at(200, 600);
    at(300, 0);
    at(500, 0);
    at(600, 600);
    assertEquals(List.of("A+0", "A-200"), events);
  }

  @Test
  void overlappingTakesEarlierThenNext() {
    routes = route(stop(A, 0, 200), stop(B, 150, 200));
    at(0, 80);
    at(120, 80);
    at(240, 80);
    assertEquals(List.of("A+0"), events);
    at(300, 260); // A-аас гарав, B дотор
    at(420, 260);
    assertEquals(List.of("A+0", "A-300", "B+300"), events);
    at(500, 80); // явсан A рүү буцсан нь B-г хаахгүй
    at(600, 450);
    assertEquals(List.of("A+0", "A-300", "B+300", "B-600"), events);
  }

  @Test
  void lateRecordsFillIn() {
    at(0, -5000);
    at(3600, 5000); // дундах цагт холболт тасарсан
    assertEquals(List.of(), events);
    at(600, 0);
    at(900, 0);
    at(960, 900);
    assertEquals(List.of("A+600", "A-960"), events);
    assertFalse(at(700, 0, 0.0));
    at(3700, 5000);
    assertEquals(2, events.size());
  }

  @Test
  void lateRecordsMoveArrivalEarlier() {
    at(1000, 0);
    at(1120, 0);
    at(500, 0);
    at(620, 0);
    assertEquals(List.of("A+1000", "A+500"), events);
  }

  @Test
  void sleepingDeviceArrivesWhenItLeaves() {
    assertTrue(at(0, 100, 0.0));
    at(3600, 3000);
    assertEquals(List.of("A+0", "A-3600"), events);
  }

  @Test
  void gapWhileMovingIsNotArrival() {
    assertTrue(at(0, 100, 40.0));
    at(3600, 3000);
    assertTrue(at(4000, 0, 0.0)); // зогссон ч дараагийн цэг хүртэлх замд бүх хугацаа нь орно
    at(4180, 2900);
    assertEquals(List.of(), events);
  }

  @Test
  void ignoresBeforeRouteAndForgetsRemovedStops() {
    routes = List.of(new RouteBook.Route(new UUID(2, 1), "t", "u", 300_000, routes.get(0).stops()));
    at(0, 0);
    at(200, 0);
    at(300, 0);
    at(420, 0);
    assertEquals(List.of("A+300"), events);
    state.retain(route(stop(B, 2000, 200)));
    assertFalse(state.stops.containsKey(A));
    assertFalse(state.live.entered.containsKey(A));
  }
}
