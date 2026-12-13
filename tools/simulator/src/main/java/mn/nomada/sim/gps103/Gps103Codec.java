package mn.nomada.sim.gps103;

import java.time.Instant;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.util.Locale;
import mn.nomada.sim.proto.Coordinates;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.MalformedPacketException;

/**
 * GPS103 (Coban/Xexun TK103, TK103B): нэвтрэлт {@code ##,imei:<imei>,A;} → сервер {@code LOAD};
 * heartbeat {@code <imei>;} → {@code ON}; байршил {@code
 * imei:<imei>,tracker,YYMMDDhhmmss,,F,hhmmss.000,A,DDMM.MMMM,N,DDDMM.MMMM,E,хурд,чиглэл,өндөр,асаалт,хаалга,,,;}.
 * Checksum байхгүй; сервер байршлыг баталгаажуулдаггүй. Хурд — зангилаа (Traccar).
 */
public final class Gps103Codec {
  private Gps103Codec() {}

  public static final String LOAD = "LOAD";

  public static final String ON = "ON";

  /** {@code …;} мессежийн дээд урт (sink-ийн хязгаар). */
  public static final int MAX_MESSAGE = 1024;

  public static String login(String imei) {
    return "##,imei:" + imei + ",A;";
  }

  /** Задалсан байршил — талбаруудыг бичигдсэнээр нь (дахин кодлоход байт бүрээр таарна). */
  public record Location(
      String imei,
      String alarm,
      String localTime,
      String phone,
      String time,
      String validity,
      String lat,
      String ns,
      String lon,
      String ew,
      String speed,
      String course,
      String tail) {

    /** Төхөөрөмжийн «орон нутгийн» цагийг UTC-ээр бичнэ (симулятор цагийн бүсгүй). */
    public static Location of(Fix f, String imei) {
      ZonedDateTime t = Instant.ofEpochMilli(f.timeMs()).atZone(ZoneOffset.UTC);
      String hms =
          String.format(Locale.ROOT, "%02d%02d%02d", t.getHour(), t.getMinute(), t.getSecond());
      return new Location(
          imei,
          "tracker",
          String.format(
                  Locale.ROOT,
                  "%02d%02d%02d",
                  t.getYear() % 100,
                  t.getMonthValue(),
                  t.getDayOfMonth())
              + hms,
          "",
          hms + ".000",
          "A",
          Coordinates.degreesMinutes(Math.abs(f.lat()), 2),
          f.lat() >= 0 ? "N" : "S",
          Coordinates.degreesMinutes(Math.abs(f.lon()), 3),
          f.lon() >= 0 ? "E" : "W",
          String.format(Locale.ROOT, "%.2f", Coordinates.knots(f.speedKmh())),
          String.format(Locale.ROOT, "%.2f", (double) Math.floorMod(f.heading(), 360)),
          "," + f.altitude() + "," + (f.ignition() ? 1 : 0) + ",0,,,");
    }

    public double latitudeDegrees() {
      double v = Coordinates.parseDegreesMinutes(lat);
      return ns.equals("S") ? -v : v;
    }

    public double longitudeDegrees() {
      double v = Coordinates.parseDegreesMinutes(lon);
      return ew.equals("W") ? -v : v;
    }

    /** {@code ;}-гүй мессеж. */
    public String format() {
      return "imei:"
          + String.join(
              ",", imei, alarm, localTime, phone, "F", time, validity, lat, ns, lon, ew, speed,
              course)
          + tail;
    }
  }

  /**
   * Стандарт {@code F} (GPS-тэй) байршил: {@code imei:} + 15 орон, цаг {@code hhmmss(.sss)},
   * DDMM.MMMM координат. {@code L} (зөвхөн үүрэн сүлжээ), OBD, {@code *}-ээр төгссөн хувилбарыг
   * хүлээн авахгүй. Төгсгөлийн {@code ;} байхгүй байна.
   */
  public static Location parse(String message) {
    if (!message.startsWith("imei:")) {
      throw new MalformedPacketException("GPS103: 'imei:' биш");
    }
    String[] f = message.substring(5).split(",", -1);
    require(f.length >= 13, "талбар дутуу");
    require(digits(f[0]) && f[0].length() >= 15 && f[0].length() <= 16, "IMEI");
    require(f[2].isEmpty() || digits(f[2]), "орон нутгийн цаг");
    require(f[4].equals("F"), "F (GPS) биш");
    String hms = f[5].contains(".") ? f[5].substring(0, f[5].indexOf('.')) : f[5];
    require(hms.length() == 6 && digits(hms) && decimal(f[5]), "цаг");
    require(f[6].equals("A") || f[6].equals("V"), "хүчинтэй эсэх");
    require(f[8].equals("N") || f[8].equals("S"), "N/S");
    require(f[10].equals("E") || f[10].equals("W"), "E/W");
    require(coordinate(f[7], 90) && coordinate(f[9], 180), "координат");
    require(f[11].isEmpty() || decimal(f[11]), "хурд");
    require(f[12].isEmpty() || decimal(f[12]), "чиглэл");
    StringBuilder tail = new StringBuilder();
    for (int i = 13; i < f.length; i++) {
      tail.append(',').append(f[i]);
    }
    return new Location(
        f[0], f[1], f[2], f[3], f[5], f[6], f[7], f[8], f[9], f[10], f[11], f[12], tail.toString());
  }

  private static boolean coordinate(String v, double max) {
    if (!decimal(v)) {
      return false;
    }
    try {
      return Coordinates.parseDegreesMinutes(v) <= max;
    } catch (MalformedPacketException e) {
      return false;
    }
  }

  private static void require(boolean ok, String what) {
    if (!ok) {
      throw new MalformedPacketException("GPS103: " + what);
    }
  }

  static boolean digits(String s) {
    return !s.isEmpty() && s.chars().allMatch(c -> c >= '0' && c <= '9');
  }

  static boolean decimal(String s) {
    int dot = s.indexOf('.');
    if (dot < 0) {
      return digits(s);
    }
    return digits(s.substring(0, dot)) && (dot == s.length() - 1 || digits(s.substring(dot + 1)));
  }
}
