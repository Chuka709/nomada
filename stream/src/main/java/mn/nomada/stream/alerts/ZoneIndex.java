package mn.nomada.stream.alerts;

import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Дүрмийн геозонууд. Нүд бүрд ойр геозоныг нэг л удаа шүүж санана: цэг бүрийг мянган геозонтой
 * тулгахгүй. Stream thread-ууд зэрэг ашиглана.
 */
final class ZoneIndex {

  /** Хилийн зурвас: дотроос гарсанд тооцох зай (ADR-0019 §3). */
  static final double BUFFER_M = 50;

  private static final double CELL_DEG = 0.05;

  /** Санах ойн хязгаар: дүүрвэл цэвэрлээд дахин цуглуулна. */
  private static final int MAX_CELLS = 10_000;

  private final List<Zone> zones;
  private final Map<Long, List<Zone>> cells = new ConcurrentHashMap<>();

  ZoneIndex(List<Zone> zones) {
    this.zones = List.copyOf(zones);
  }

  boolean isEmpty() {
    return zones.isEmpty();
  }

  /** Санасан нүдний тоо. */
  int cachedCells() {
    return cells.size();
  }

  /** Хамгийн ойрын геозон хүртэлх зай; аль нэгэнд нь дотор бол 0, бүгд хол бол хязгааргүй. */
  double distanceM(double lat, double lon) {
    long x = (long) Math.floor(lon / CELL_DEG);
    long y = (long) Math.floor(lat / CELL_DEG);
    long key = x * 100_000 + y;
    List<Zone> near = cells.get(key);
    if (near == null) {
      near =
          zones.stream()
              .filter(z -> z.near(x * CELL_DEG, y * CELL_DEG, CELL_DEG, BUFFER_M))
              .toList();
      if (cells.size() >= MAX_CELLS) {
        cells.clear();
      }
      cells.put(key, near);
    }
    double best = Double.POSITIVE_INFINITY;
    for (Zone z : near) {
      best = Math.min(best, z.distanceM(lat, lon, BUFFER_M));
      if (best <= 0) {
        break;
      }
    }
    return best;
  }
}
