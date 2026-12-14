package mn.nomada.sim.fifotrack;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.MalformedPacketException;

/**
 * Fifotrack GPRS протокол (A100, A300, A600, Q1, Q2 г.м.). Мессеж: {@code $$<урт>,<IMEI>,<index
 * hex>,<команд>,<өгөгдөл>*<checksum>} + {@code \r\n}. Урт нь эхний таслалын дараахаас {@code *}-ийг
 * оролцуулан. Checksum = {@code *}-ээс өмнөх байтын XOR, том үсгийн hex.
 *
 * <ul>
 *   <li>{@code A01} — тээврийн хэрэгслийн байршил (сервер хариулахгүй).
 *   <li>{@code A03} — шинэ (хувийн трекер) формат; сервер {@code
 *       ##<урт>,<IMEI>,<index>,A03,<цаг>*XX} хариулна (Traccar-ийн {@code sendResponse}: checksum =
 *       {@code *}-ийг оролцуулсан нийлбэр).
 * </ul>
 */
public final class FifotrackCodec {
  private FifotrackCodec() {}

  /**
   * Traccar-ийн {@code FifotrackFrameDecoder}-ийн хязгаар (32 КБ) — sink-д ердийн мессеж ≪ 1 КБ.
   */
  public static final int MAX_MESSAGE = 1024;

  static final int MCC = 428;

  static final int MNC = 88;

  private static final DateTimeFormatter TIME =
      DateTimeFormatter.ofPattern("yyMMddHHmmss").withZone(ZoneOffset.UTC);

  static String xor(byte[] bytes, int length) {
    int x = 0;
    for (int i = 0; i < length; i++) {
      x ^= bytes[i] & 0xFF;
    }
    return String.format(Locale.ROOT, "%02X", x);
  }

  static String sum(String text) {
    int s = 0;
    for (byte b : text.getBytes(StandardCharsets.US_ASCII)) {
      s += b & 0xFF;
    }
    return String.format(Locale.ROOT, "%02X", s & 0xFF);
  }

  /** {@code $$<урт>,<body>*XX\r\n}. */
  static String message(String body) {
    String text = "$$" + (body.length() + 1) + "," + body;
    return text + "*" + xor(text.getBytes(StandardCharsets.US_ASCII), text.length()) + "\r\n";
  }

  /** {@code A01}: төлөвийн 3–8 бит GSM, 28+ бит хиймэл дагуул (Traccar); оролт 1 = гал асаалт. */
  public static String a01(String imei, int index, Fix f) {
    long status = ((long) f.satellites() << 28) | ((long) (f.gsmSignal() & 0x3F) << 3);
    String body =
        String.join(
            ",",
            imei,
            Integer.toHexString(index).toUpperCase(Locale.ROOT),
            "A01",
            "",
            TIME.format(Instant.ofEpochMilli(f.timeMs())),
            "A",
            String.format(Locale.ROOT, "%.6f", f.lat()),
            String.format(Locale.ROOT, "%.6f", f.lon()),
            Integer.toString(f.speedKmh()),
            Integer.toString(Math.floorMod(f.heading(), 360)),
            Integer.toString(f.altitude()),
            Long.toString(f.odometerMeters()),
            "0",
            Long.toHexString(status).toUpperCase(Locale.ROOT),
            f.ignition() ? "01" : "00",
            "00",
            String.format(Locale.ROOT, "%d|%d|%X|%X", MCC, MNC, 0x1A2B, 0xC0FFEE),
            String.format(Locale.ROOT, "%X|0", Math.max(0, f.voltageMv() / 10)),
            "0",
            "");
    return message(body);
  }

  /** {@code A03}: GPS байршилтай хувилбар ({@code 0,A,хурд,хиймэл дагуул,lat,lon}). */
  public static String a03(String imei, int index, Fix f) {
    String body =
        String.join(
            ",",
            imei,
            Integer.toHexString(index).toUpperCase(Locale.ROOT),
            "A03",
            "",
            TIME.format(Instant.ofEpochMilli(f.timeMs())),
            String.format(Locale.ROOT, "%d|%d|%X|%X", MCC, MNC, 0x1A2B, 0xC0FFEE),
            "4.10",
            "90",
            f.ignition() ? "0001" : "0000",
            "0",
            "A",
            Integer.toString(f.speedKmh()),
            Integer.toString(f.satellites()),
            String.format(Locale.ROOT, "%.6f", f.lat()),
            String.format(Locale.ROOT, "%.6f", f.lon()));
    return message(body);
  }

  /** Traccar-ийн {@code FifotrackProtocolDecoder.sendResponse}-тэй ижил. */
  public static String response(String imei, String content) {
    int length = 1 + imei.length() + 1 + content.length();
    String response = String.format(Locale.ROOT, "##%02d,%s,%s*", length, imei, content);
    return response + sum(response) + "\r\n";
  }

  public static String a03Ack(String imei, String index, long nowMs) {
    return response(imei, index + ",A03," + TIME.format(Instant.ofEpochMilli(nowMs)));
  }

  /**
   * Шалгасан мессеж; {@code fields}: {@code $$урт}, IMEI, index, команд, … ({@code *}-ээс өмнө).
   */
  @SuppressWarnings("ArrayRecordComponent") // харьцуулахгүй, зөвхөн уншина
  public record Message(String imei, String index, String command, String[] fields) {}

  /**
   * {@code \r\n}-гүй мессежийг шалгана: {@code $$}, урт, XOR checksum. Сервер ({@code ##}) хариуг
   * {@link #readResponse}-оор.
   */
  public static Message read(String text) {
    if (!text.startsWith("$$")) {
      throw new MalformedPacketException("Fifotrack: толгой");
    }
    int star = text.length() - 3;
    if (star < 4 || text.charAt(star) != '*') {
      throw new MalformedPacketException("Fifotrack: төгсгөл *XX биш");
    }
    byte[] bytes = text.getBytes(StandardCharsets.US_ASCII);
    if (!text.substring(star + 1).equalsIgnoreCase(xor(bytes, star))) {
      throw new MalformedPacketException("Fifotrack: checksum");
    }
    return fields(text, star);
  }

  /** Серверийн {@code ##…*XX} хариу (checksum = нийлбэр). */
  public static Message readResponse(String text) {
    if (!text.startsWith("##")) {
      throw new MalformedPacketException("Fifotrack: хариуны толгой");
    }
    int star = text.length() - 3;
    if (star < 4
        || text.charAt(star) != '*'
        || !text.substring(star + 1).equalsIgnoreCase(sum(text.substring(0, star + 1)))) {
      throw new MalformedPacketException("Fifotrack: хариуны checksum");
    }
    return fields(text, star);
  }

  private static Message fields(String text, int star) {
    String[] f = text.substring(0, star).split(",", -1);
    if (f.length < 4) {
      throw new MalformedPacketException("Fifotrack: талбар дутуу");
    }
    int length;
    try {
      length = Integer.parseInt(f[0].substring(2));
    } catch (NumberFormatException e) {
      throw new MalformedPacketException("Fifotrack: урт");
    }
    int expected = text.length() - f[0].length() - 1 - 2; // таслал, XX
    if (length != expected) {
      throw new MalformedPacketException("Fifotrack: урт " + length + " ≠ " + expected);
    }
    if (f[1].isEmpty() || !f[1].chars().allMatch(Character::isDigit)) {
      throw new MalformedPacketException("Fifotrack: IMEI");
    }
    return new Message(f[1], f[2], f[3], f);
  }

  /** {@code A01}: координат ба цаг (Traccar-ийн загварын гол талбарууд). */
  public static void checkA01(Message m) {
    String[] f = m.fields();
    if (f.length < 19) {
      throw new MalformedPacketException("Fifotrack A01: талбар " + f.length);
    }
    location(f[5], f[7], f[8]);
  }

  /** {@code A03} (GPS-тэй): координат ба цаг. */
  public static void checkA03(Message m) {
    String[] f = m.fields();
    if (f.length != 16 || !f[10].equals("0")) {
      throw new MalformedPacketException("Fifotrack A03: GPS-тэй хувилбар биш");
    }
    location(f[5], f[14], f[15]);
  }

  private static void location(String time, String lat, String lon) {
    try {
      double a = Double.parseDouble(lat);
      double o = Double.parseDouble(lon);
      if (time.length() != 12 || Math.abs(a) > 90 || Math.abs(o) > 180) {
        throw new MalformedPacketException("Fifotrack: координат/цаг");
      }
    } catch (NumberFormatException e) {
      throw new MalformedPacketException("Fifotrack: тоо биш");
    }
  }
}
