package mn.nomada.stream.alerts;

import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Олон машин зэрэг чимээгүй болсон бол манай талын (gateway, сүлжээ, оператор) гэмтэл гэж үзэж,
 * машин бүрээр «холболт тасарсан» гэж мэдэгдэхгүй (ADR-0019 §4). Процессын бүх partition-ийг
 * нийлүүлж тооцно.
 */
final class OutageGuard {

  /**
   * Явж байсан машин ийм удаан чимээгүй бол тасарсанд тоолно. Дүрмийн хамгийн бага босгоос (5
   * минут) богино: шийдэхээс өмнө бүх partition мэдээлсэн байна.
   */
  static final long SILENT_MS = 4 * 60_000;

  /** «Зэрэг»: сүүлийн мэдээ нь ийм зөрүүтэй. */
  private static final long TOGETHER_MS = 3 * 60_000;

  private static final double SHARE = 0.2;
  private static final int MIN_UNITS = 20;

  /** Цөөн машинтай үед: гуравдугаараас нь, талаас олон нь. Цуваа сүлжээгүй газар орж болно. */
  private static final int MIN_UNITS_SMALL = 3;

  private static final double SHARE_SMALL = 0.5;

  /** Үүнээс удаан хүлээхгүй: гэмтэл биш, үнэхээр тасарсан байж болно. */
  static final long MAX_HOLD_MS = 6 * 3_600_000L;

  /**
   * @param active мэдээлэл ирж байгаа, явж буй машин
   * @param silent явж байгаад чимээгүй болсон, хараахан мэдэгдээгүй машины сүүлийн мэдээний цаг,
   *     өсөхөөр
   */
  record Part(int active, List<Long> silent) {}

  private final Map<Object, Part> parts = new ConcurrentHashMap<>();

  void report(Object task, Part part) {
    parts.put(task, part);
  }

  void remove(Object task) {
    parts.remove(task);
  }

  boolean outage(long lastSeen) {
    int active = 0;
    int together = 0;
    for (Part p : parts.values()) {
      active += p.active();
      together +=
          lowerBound(p.silent(), lastSeen + TOGETHER_MS + 1)
              - lowerBound(p.silent(), lastSeen - TOGETHER_MS);
    }
    double share = together / (double) Math.max(1, active + together);
    return (together >= MIN_UNITS && share > SHARE)
        || (together >= MIN_UNITS_SMALL && share > SHARE_SMALL);
  }

  private static int lowerBound(List<Long> sorted, long v) {
    int i = Collections.binarySearch(sorted, v);
    if (i < 0) {
      return -i - 1;
    }
    while (i > 0 && sorted.get(i - 1) == v) {
      i--;
    }
    return i;
  }
}
