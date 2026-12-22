package mn.nomada.stream.alerts;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;

/**
 * Долоо хоногийн цагийн цонхнууд байгууллагын цагийн бүсээр. Шөнө дамжсан цонх эхэлсэн өдрөөрөө
 * тооцогдоно; {@code from == to} — бүтэн өдөр.
 */
final class Schedule {

  /** {@code days} — битийн олонлог, ISO өдөр 1–7. */
  private record Window(int days, int from, int to) {}

  private final List<Window> windows;
  private final ZoneId zone;

  private Schedule(List<Window> windows, ZoneId zone) {
    this.windows = windows;
    this.zone = zone;
  }

  /** {@code node} null эсвэл JSON null бол үргэлж. */
  static Schedule parse(JsonNode node, ZoneId zone) {
    List<Window> out = new ArrayList<>();
    for (JsonNode w : node) {
      int days = 0;
      for (JsonNode d : w.path("days")) {
        days |= 1 << d.asInt();
      }
      out.add(new Window(days, minutes(w.path("from")), minutes(w.path("to"))));
    }
    return new Schedule(List.copyOf(out), zone);
  }

  private static int minutes(JsonNode hhmm) {
    return LocalTime.parse(hhmm.asText()).toSecondOfDay() / 60;
  }

  boolean contains(long epochMs) {
    if (windows.isEmpty()) {
      return true;
    }
    LocalDateTime local = LocalDateTime.ofInstant(Instant.ofEpochMilli(epochMs), zone);
    int day = local.getDayOfWeek().getValue();
    int yesterday = day == 1 ? 7 : day - 1;
    int now = local.getHour() * 60 + local.getMinute();
    for (Window w : windows) {
      boolean today = (w.days() & (1 << day)) != 0 && now >= w.from();
      if (w.from() < w.to()
          ? today && now < w.to()
          : today || ((w.days() & (1 << yesterday)) != 0 && now < w.to())) {
        return true;
      }
    }
    return false;
  }
}
