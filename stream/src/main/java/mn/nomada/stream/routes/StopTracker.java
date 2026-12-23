package mn.nomada.stream.routes;

import java.util.List;
import java.util.UUID;
import mn.nomada.stream.quality.QualityFilter;
import mn.nomada.stream.routes.UnitProgress.Lane;
import mn.nomada.stream.routes.UnitProgress.StopState;
import org.jspecify.annotations.Nullable;

/**
 * Цэгт ирсэн, явсан (ADR-0021 §4). Цэвэр функц: төлөв ба нэг байрлал → үйл явдал.
 *
 * <ul>
 *   <li>Ирсэн — радиуст орж {@link #DWELL_MS} болсон; цаг нь орсон мөч.
 *   <li>Явсан — хилээс {@link #EXIT_M} цааш гарсан.
 *   <li>Радиусууд давхцвал дарааллаар түрүүлж буй, ирээгүй эсвэл яг одоо зогсож буй цэг.
 * </ul>
 */
final class StopTracker {

  static final long DWELL_MS = 120_000;
  static final double EXIT_M = 50;

  /** Зогссон гэж үзэх хурд, км/ц: GPS-ийн савлалтыг оруулаад. */
  private static final double STOPPED_KMH = 5;

  /** Унтсан төхөөрөмжийн дараагийн байрлал хүртэл явсан байж болох хурд, м/с (≈ 60 км/ц). */
  private static final double TRAVEL_MPS = 16.7;

  private StopTracker() {}

  record Fix(long t, double lat, double lon, @Nullable Double speed) {}

  interface Sink {
    void event(RouteBook.Route route, UUID stop, boolean arrived, long at);
  }

  /** Бичлэгийг тооцсон эсэх: өмнө тооцсон цагаас хуучин бол false. */
  static boolean step(UnitProgress state, Fix fix, List<RouteBook.Route> routes, Sink sink) {
    // Холболт тасарч хожим ирсэн бичлэг шинэтэй сүлжилдэн ирдэг: тусад нь, өөрийнх нь дарааллаар.
    Lane lane = fix.t() > state.live.lastT ? state.live : state.late;
    if (fix.t() <= lane.lastT) {
      return false;
    }
    for (RouteBook.Route route : routes) {
      if (fix.t() >= route.fromMs()) {
        route(state, lane, fix, route, sink);
      }
    }
    lane.lastT = fix.t();
    lane.lat = fix.lat();
    lane.lon = fix.lon();
    lane.stopped = fix.speed() != null && fix.speed() <= STOPPED_KMH;
    return true;
  }

  private static void route(
      UnitProgress state, Lane lane, Fix fix, RouteBook.Route route, Sink sink) {
    boolean taken = false;
    for (RouteBook.Stop stop : route.stops()) {
      double m = QualityFilter.distanceM(fix.lat(), fix.lon(), stop.lat(), stop.lon());
      StopState s = state.stops.computeIfAbsent(stop.id(), k -> new StopState());
      Long entered = lane.entered.get(stop.id());
      if (m > stop.radiusM() + EXIT_M) {
        if (entered != null) {
          lane.entered.remove(stop.id());
          if (sleptInside(lane, fix, entered)) {
            arrived(s, route, stop, entered, sink);
          }
        }
        if (s.arrivedAt != null && s.departedAt == null && fix.t() > s.arrivedAt) {
          s.departedAt = fix.t();
          sink.event(route, stop.id(), false, fix.t());
        }
        continue;
      }
      if (m > stop.radiusM() && entered == null) {
        continue; // хилийн орчимд, ороогүй
      }
      // Явсан цэг рүү буцаж ирсэн нь дараагийн цэгт саад болохгүй.
      boolean here = s.departedAt == null;
      if (taken) {
        lane.entered.remove(stop.id());
        continue;
      }
      taken = here;
      if (entered == null) {
        entered = fix.t();
        lane.entered.put(stop.id(), entered);
      }
      if (fix.t() - entered >= DWELL_MS) {
        arrived(s, route, stop, entered, sink);
      }
    }
  }

  private static void arrived(
      StopState s, RouteBook.Route route, RouteBook.Stop stop, long at, Sink sink) {
    // Хожуу ирсэн бичлэг бодит, илүү эрт цагийг өгч болно. Явснаас хойш дахин орсон нь ирсэн цаг
    // биш.
    if (s.arrivedAt == null || at < s.arrivedAt) {
      s.arrivedAt = at;
      sink.event(route, stop.id(), true, at);
    }
  }

  /**
   * Зарим төхөөрөмж зогсоод унтаж, хөдөлсний дараа л дахин илгээдэг: радиус дотор 2 минут болсон
   * бичлэг хэзээ ч ирэхгүй. Дотор нь зогссон, дараагийн байрлал хүртэлх замыг хасаад ч 2 минут
   * үлдэж байвал ирсэн.
   */
  private static boolean sleptInside(Lane lane, Fix fix, long entered) {
    double travelMs =
        QualityFilter.distanceM(lane.lat, lane.lon, fix.lat(), fix.lon()) / TRAVEL_MPS * 1000;
    return lane.stopped && fix.t() - travelMs - entered >= DWELL_MS;
  }
}
