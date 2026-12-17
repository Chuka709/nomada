package mn.nomada.sim.replay;

import java.time.Instant;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;
import mn.nomada.sim.proto.Coordinates;
import org.jspecify.annotations.Nullable;

/**
 * Wialon-ы мессежийн экспортын (.wln) нэг {@code REG} мөр → Wialon IPS 2.0-ийн бичлэг (CRC-гүй, 16
 * талбар). Экспорт: {@code REG;unix-сек;уртраг;өргөрөг;хурд;чиглэл;параметрийн бүлгүүд…}. Бүлэг бүр
 * {@code нэр:утга,нэр:утга}. {@code ALT}, {@code SATS}, {@code hdop}-ийг бичлэгийн талбарт, бусдыг
 * IPS-ийн параметр ({@code нэр:төрөл:утга}; 1 бүхэл, 2 бутархай, 3 текст) болгоно — Wialon-д байсан
 * бүх параметр gateway-д хүрнэ.
 *
 * @param timeMs төхөөрөмжийн цаг (UTC, мс)
 * @param ipsRecord {@code #B#}-д орох бичлэг
 */
public record WlnRecord(long timeMs, String ipsRecord) {
  /** Teltonika AVL ID 239 — асаалт. */
  static final String TELTONIKA_IGNITION = "io_239";

  private static final Pattern INTEGER = Pattern.compile("-?\\d{1,18}");
  private static final Pattern DECIMAL = Pattern.compile("-?\\d+\\.\\d+(?:[eE]-?\\d+)?");

  /** {@code REG} биш эсвэл эвдэрсэн мөрөнд {@code null}. */
  public static @Nullable WlnRecord parse(String line) {
    String[] f = line.split(";", -1);
    if (f.length < 6 || !f[0].equals("REG")) {
      return null;
    }
    long seconds;
    double lon;
    double lat;
    double speed;
    double course;
    try {
      seconds = Long.parseLong(f[1]);
      lon = Double.parseDouble(f[2]);
      lat = Double.parseDouble(f[3]);
      speed = Double.parseDouble(f[4]);
      course = Double.parseDouble(f[5]);
    } catch (NumberFormatException e) {
      return null;
    }
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || speed < 0 || seconds <= 0) {
      return null;
    }
    String altitude = "NA";
    String satellites = "NA";
    String hdop = "NA";
    boolean hasIgnition = false;
    @Nullable String teltonikaIgnition = null;
    List<String> params = new ArrayList<>();
    for (int g = 6; g < f.length; g++) {
      for (String kv : f[g].split(",", -1)) {
        int colon = kv.indexOf(':');
        if (colon <= 0) {
          continue;
        }
        String name = kv.substring(0, colon);
        String value = kv.substring(colon + 1);
        switch (name) {
          case "ALT" -> altitude = number(value, altitude);
          case "SATS" -> satellites = INTEGER.matcher(value).matches() ? value : satellites;
          case "hdop" -> hdop = number(value, hdop);
          default -> {
            String p = param(name, value);
            if (p != null) {
              params.add(p);
            }
            if (name.equals("ign")) {
              hasIgnition = true;
            } else if (name.equals(TELTONIKA_IGNITION) && INTEGER.matcher(value).matches()) {
              teltonikaIgnition = value;
            }
          }
        }
      }
    }
    // Teltonika-гийн асаалт (AVL ID 239) → Wialon IPS-ийн нийтлэг `ign`. Эс тэгвээс gateway
    // асаалтыг мэдэхгүй, аялал/зогсолтыг Wialon-той харьцуулах боломжгүй.
    if (!hasIgnition && teltonikaIgnition != null) {
      params.add("ign:1:" + teltonikaIgnition);
    }
    // Байршилгүй мөр (0, 0): хиймэл дагуулыг 0 болгож gateway-д хүчингүй (valid = false) гэж
    // мэдэгдэнэ — эс тэгвээс Гвинейн булан дахь цэг аялалд орно.
    if (lat == 0 && lon == 0) {
      satellites = "0";
    }
    ZonedDateTime t = Instant.ofEpochSecond(seconds).atZone(ZoneOffset.UTC);
    String record =
        String.format(
            Locale.ROOT,
            "%02d%02d%02d;%02d%02d%02d;%s;%s;%s;%s;%d;%d;%s;%s;%s;NA;NA;;NA;%s",
            t.getDayOfMonth(),
            t.getMonthValue(),
            t.getYear() % 100,
            t.getHour(),
            t.getMinute(),
            t.getSecond(),
            Coordinates.degreesMinutes(Math.abs(lat), 2),
            lat >= 0 ? "N" : "S",
            Coordinates.degreesMinutes(Math.abs(lon), 3),
            lon >= 0 ? "E" : "W",
            Math.round(speed),
            Math.floorMod(Math.round(course), 360),
            altitude,
            satellites,
            hdop,
            String.join(",", params));
    return new WlnRecord(seconds * 1000, record);
  }

  private static String number(String value, String fallback) {
    return INTEGER.matcher(value).matches() || DECIMAL.matcher(value).matches() ? value : fallback;
  }

  /**
   * IPS параметр. Нэрэнд IPS-ийн тусгаарлагч ({@code ; , : |}) байвал алгасна. Текстийн утгаас
   * тусгаарлагчийг хасна (Wialon экспортод хашилттай).
   */
  private static @Nullable String param(String name, String value) {
    if (name.chars().anyMatch(c -> c == ';' || c == ',' || c == ':' || c == '|' || c == ' ')) {
      return null;
    }
    if (INTEGER.matcher(value).matches()) {
      return name + ":1:" + value;
    }
    if (DECIMAL.matcher(value).matches()) {
      return name + ":2:" + value;
    }
    String text = value.replace("\"", "").replaceAll("[;,:|\\r\\n]", " ").trim();
    return text.isEmpty() ? null : name + ":3:" + text;
  }
}
