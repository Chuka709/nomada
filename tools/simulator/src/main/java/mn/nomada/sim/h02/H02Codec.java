package mn.nomada.sim.h02;

import java.time.Instant;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.util.Locale;
import mn.nomada.sim.proto.Coordinates;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.MalformedPacketException;

/**
 * H02 (Sinotrack, «HQ» протокол) текст хэлбэр: {@code
 * *HQ,<id>,V1,HHMMSS,A,DDMM.MMMM,N,DDDMM.MMMM,E,хурд(зангилаа),чиглэл,DDMMYY,төлөв#}. Checksum,
 * нэвтрэлт байхгүй; сервер байршлыг баталгаажуулдаггүй. Төлөвийн 10-р бит 0 = асаалттай (Traccar).
 */
public final class H02Codec {
  private H02Codec() {}

  /** Асаалттай / унтраалттай үеийн төлөвийн 32 бит (бусад бит — дохиолол байхгүй). */
  static final String STATUS_IGNITION_ON = "FFFFFBFF";

  static final String STATUS_IGNITION_OFF = "FFFFFFFF";

  /** {@code *..,…#} мессежийн дээд урт (sink-ийн хязгаар). */
  public static final int MAX_MESSAGE = 1024;

  /** Задалсан V1 мессеж — талбаруудыг бичигдсэнээр нь (дахин кодлоход байт бүрээр таарна). */
  public record Location(
      String maker,
      String id,
      String time,
      String validity,
      String lat,
      String ns,
      String lon,
      String ew,
      String speed,
      String course,
      String date,
      String status,
      String tail) {

    public static Location of(Fix f, String id) {
      ZonedDateTime t = Instant.ofEpochMilli(f.timeMs()).atZone(ZoneOffset.UTC);
      return new Location(
          "HQ",
          id,
          String.format(Locale.ROOT, "%02d%02d%02d", t.getHour(), t.getMinute(), t.getSecond()),
          "A",
          Coordinates.degreesMinutes(Math.abs(f.lat()), 2),
          f.lat() >= 0 ? "N" : "S",
          Coordinates.degreesMinutes(Math.abs(f.lon()), 3),
          f.lon() >= 0 ? "E" : "W",
          String.format(Locale.ROOT, "%.2f", Coordinates.knots(f.speedKmh())),
          String.format(Locale.ROOT, "%03d", Math.floorMod(f.heading(), 360)),
          String.format(
              Locale.ROOT, "%02d%02d%02d", t.getDayOfMonth(), t.getMonthValue(), t.getYear() % 100),
          f.ignition() ? STATUS_IGNITION_ON : STATUS_IGNITION_OFF,
          "");
    }

    public double latitudeDegrees() {
      double v = Coordinates.parseDegreesMinutes(lat);
      return ns.equals("S") ? -v : v;
    }

    public double longitudeDegrees() {
      double v = Coordinates.parseDegreesMinutes(lon);
      return ew.equals("W") ? -v : v;
    }

    public boolean ignition() {
      return (Long.parseLong(status, 16) & (1L << 10)) == 0;
    }

    public String format() {
      return "*"
          + String.join(
              ",", maker, id, "V1", time, validity, lat, ns, lon, ew, speed, course, date, status)
          + tail
          + "#";
    }
  }

  /**
   * {@code *…#} мессежийн төрөл ({@code V1}, {@code HTBT}, …); {@code #}, тэргүүлэх {@code *}-гүй
   * бол алдаа.
   */
  public static String type(String message) {
    if (!message.startsWith("*") || !message.endsWith("#")) {
      throw new MalformedPacketException("H02: '*…#' биш");
    }
    String[] f = message.substring(1, message.length() - 1).split(",", -1);
    if (f.length < 3) {
      throw new MalformedPacketException("H02: талбар дутуу");
    }
    return f[2];
  }

  /**
   * Стандарт V1 мессеж (DDMM.MMMM координат, HHMMSS, DDMMYY, 8 hex төлөв). Traccar-ийн бусад
   * хувилбарыг (компакт/хасах тэмдэгтэй координат, батарейн талбар) хүлээн авахгүй.
   */
  public static Location parse(String message) {
    if (!type(message).equals("V1")) {
      throw new MalformedPacketException("H02: V1 биш");
    }
    String body = message.substring(1, message.length() - 1);
    String[] f = body.split(",", -1);
    if (f.length < 13) {
      throw new MalformedPacketException("H02: V1 талбар дутуу (" + f.length + ")");
    }
    require(f[0].length() == 2, "үйлдвэрлэгч");
    require(!f[1].isEmpty() && digits(f[1]), "ID");
    require(f[3].length() == 6 && digits(f[3]), "цаг");
    require(f[4].equals("A") || f[4].equals("V") || f[4].equals("B"), "хүчинтэй эсэх");
    require(f[6].equals("N") || f[6].equals("S"), "N/S");
    require(f[8].equals("E") || f[8].equals("W"), "E/W");
    require(coordinate(f[5], 90) && coordinate(f[7], 180), "координат");
    require(decimal(f[9].strip()) && (f[10].isEmpty() || decimal(f[10])), "хурд/чиглэл");
    require(f[11].length() == 6 && digits(f[11]), "огноо");
    require(f[12].length() == 8 && hex(f[12]), "төлөв");
    StringBuilder tail = new StringBuilder();
    for (int i = 13; i < f.length; i++) {
      tail.append(',').append(f[i]);
    }
    return new Location(
        f[0], f[1], f[3], f[4], f[5], f[6], f[7], f[8], f[9], f[10], f[11], f[12], tail.toString());
  }

  private static boolean coordinate(String v, double max) {
    if (!decimal(v)) {
      return false;
    }
    double d;
    try {
      d = Coordinates.parseDegreesMinutes(v);
    } catch (MalformedPacketException e) {
      return false;
    }
    return d <= max;
  }

  private static void require(boolean ok, String what) {
    if (!ok) {
      throw new MalformedPacketException("H02: " + what);
    }
  }

  static boolean digits(String s) {
    return !s.isEmpty() && s.chars().allMatch(c -> c >= '0' && c <= '9');
  }

  private static boolean hex(String s) {
    return s.chars().allMatch(c -> Character.digit(c, 16) >= 0);
  }

  /** {@code 12}, {@code 12.5} — тэмдэггүй аравтын тоо. */
  static boolean decimal(String s) {
    int dot = s.indexOf('.');
    if (dot < 0) {
      return digits(s);
    }
    return digits(s.substring(0, dot)) && (dot == s.length() - 1 || digits(s.substring(dot + 1)));
  }
}
