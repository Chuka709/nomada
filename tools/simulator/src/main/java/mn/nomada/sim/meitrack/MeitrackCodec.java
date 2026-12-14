package mn.nomada.sim.meitrack;

import io.netty.buffer.ByteBuf;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.MalformedPacketException;

/**
 * Meitrack GPRS протокол (T1, T333, T366/T366G, MVT380, P88L г.м.). Фрейм: {@code
 * $$<flag><урт>,<IMEI>,<команд>,<өгөгдөл>*<checksum>\r\n}; серверээс {@code @@}-ээр эхэлнэ. Урт нь
 * эхний таслалаас {@code \r\n} хүртэл (хоёуланг оролцуулна). Checksum = {@code *}-ийг оролцуулсан
 * бүх байтын нийлбэр mod 256, том үсгийн hex.
 *
 * <ul>
 *   <li>{@code AAA} — бодит цагийн текст байршил (сервер хариулахгүй).
 *   <li>{@code CCC} — хоёртын blackbox: толгой 8 байт + 52 байтын бичлэгүүд (little-endian); сервер
 *       {@code @@<flag><урт>,<IMEI>,CCC,<тоо>*XX\r\n}-ээр баталгаажуулна.
 * </ul>
 */
public final class MeitrackCodec {
  private MeitrackCodec() {}

  /** Traccar-ийн {@code MAX_FRAME_LENGTH_LARGE}. */
  public static final int MAX_FRAME = 32 * 1024;

  /** CCC-ийн нэг бичлэг. */
  public static final int RECORD = 0x34;

  /**
   * CCC толгой: протоколын хувилбар (2), бичлэгийн хэмжээ (2), үлдсэн кэш (4) — Traccar алгасна.
   */
  static final int CCC_HEADER = 8;

  /** «Хугацаагаар хянах» үйл явдал (Traccar-ийн жишээний ихэнх). */
  static final int EVENT_TRACK = 35;

  /** CCC-ийн цаг 2000-01-01-ээс секундээр. */
  static final long EPOCH_2000 = 946_684_800L;

  /** Монгол (MCC 428), Unitel (MNC 88). */
  static final int MCC = 428;

  static final int MNC = 88;

  private static final DateTimeFormatter TIME =
      DateTimeFormatter.ofPattern("yyMMddHHmmss").withZone(ZoneOffset.UTC);

  /** Пакет бүрд эргэлдэх flag тэмдэгт (бодит төхөөрөмж ч мөн адил). */
  public static char flag(int sequence) {
    return (char) ('A' + Math.floorMod(sequence, 26));
  }

  /** {@code *}-ийг оролцуулсан нийлбэр, том үсгийн hex. */
  static String checksum(byte[] bytes, int length) {
    int sum = 0;
    for (int i = 0; i < length; i++) {
      sum += bytes[i] & 0xFF;
    }
    return String.format(Locale.ROOT, "%02X", sum & 0xFF);
  }

  /** {@code prefix} = {@code $$} (төхөөрөмж) эсвэл {@code @@} (сервер). */
  static byte[] frame(String prefix, char flag, byte[] body) {
    int length = 1 + body.length + 5; // таслал + body + *XX\r\n
    ByteArrayOutputStream out = new ByteArrayOutputStream(body.length + 16);
    out.writeBytes((prefix + flag + length + ",").getBytes(StandardCharsets.US_ASCII));
    out.writeBytes(body);
    out.write('*');
    byte[] head = out.toByteArray();
    out.writeBytes((checksum(head, head.length) + "\r\n").getBytes(StandardCharsets.US_ASCII));
    return out.toByteArray();
  }

  /** {@code AAA} мессеж (T366 г.м.-ийн анхдагч загвар: ADC hex, батарей/тэжээл /100 В). */
  public static byte[] aaa(char flag, String imei, Fix f) {
    String body =
        String.join(
            ",",
            imei,
            "AAA",
            Integer.toString(EVENT_TRACK),
            String.format(Locale.ROOT, "%.6f", f.lat()),
            String.format(Locale.ROOT, "%.6f", f.lon()),
            TIME.format(Instant.ofEpochMilli(f.timeMs())),
            "A",
            Integer.toString(f.satellites()),
            Integer.toString(f.gsmSignal()),
            Integer.toString(f.speedKmh()),
            Integer.toString(Math.floorMod(f.heading(), 360)),
            "1.0",
            Integer.toString(f.altitude()),
            Long.toString(f.odometerMeters()),
            "0",
            String.format(Locale.ROOT, "%d|%d|%04X|%08X", MCC, MNC, 0x1A2B, 0x00C0FFEE),
            f.ignition() ? "0100" : "0000",
            String.format(
                Locale.ROOT, "0000|0000|0000|%04X|%04X", 410, Math.max(0, f.voltageMv() / 10)),
            "",
            "");
    return frame("$$", flag, body.getBytes(StandardCharsets.US_ASCII));
  }

  /** {@code CCC} — бүх бичлэг нэг фреймд (Traccar-ийн {@code decodeBinaryC}-ийн уншдаг бүтэц). */
  public static byte[] ccc(char flag, String imei, List<Fix> fixes) {
    ByteBuffer buf =
        ByteBuffer.allocate(imei.length() + 5 + CCC_HEADER + RECORD * fixes.size())
            .order(ByteOrder.LITTLE_ENDIAN);
    buf.put((imei + ",CCC,").getBytes(StandardCharsets.US_ASCII));
    buf.putShort((short) 0x0102).putShort((short) RECORD).putInt(0);
    for (Fix f : fixes) {
      buf.put((byte) EVENT_TRACK);
      buf.putInt((int) Math.round(f.lat() * 1_000_000));
      buf.putInt((int) Math.round(f.lon() * 1_000_000));
      buf.putInt((int) (f.timeMs() / 1000 - EPOCH_2000));
      buf.put((byte) 1); // хүчинтэй
      buf.put((byte) f.satellites());
      buf.put((byte) f.gsmSignal());
      buf.putShort((short) f.speedKmh());
      buf.putShort((short) Math.floorMod(f.heading(), 360));
      buf.putShort((short) 10); // HDOP × 10
      buf.putShort((short) Math.max(0, f.altitude())); // тэмдэггүй
      buf.putInt((int) f.odometerMeters());
      buf.putInt(0); // ажилласан хугацаа
      buf.putShort((short) MCC)
          .putShort((short) MNC)
          .putShort((short) 0x1A2B)
          .putShort((short) 0xBEEF);
      buf.putShort((short) (f.ignition() ? 1 : 0)); // төлөв (оролт)
      buf.putShort((short) 0); // AD1
      buf.putShort((short) 410); // батарей, /100 В
      buf.putShort((short) Math.max(0, f.voltageMv() / 10)); // гадаад тэжээл
      buf.putInt(0); // geofence
    }
    return frame("$$", flag, buf.array());
  }

  /**
   * Traccar-ийн {@code MeitrackProtocolDecoder.decodeBinaryC}-ийн хариу (уртын талбарыг ч ижил).
   */
  public static String cccAck(char flag, String imei, int count) {
    String command = "@@" + flag + (27 + count / 10) + "," + imei + ",CCC," + count + "*";
    byte[] bytes = command.getBytes(StandardCharsets.US_ASCII);
    return command + checksum(bytes, bytes.length) + "\r\n";
  }

  /**
   * Бүтэн фреймийн урт, бүрэн ирээгүй бол -1. Traccar-ийн {@code MeitrackFrameDecoder}-тэй ижил:
   * урт = эхний таслал хүртэлх байт + уртын талбар.
   */
  public static int frameLength(ByteBuf in) {
    int start = in.readerIndex();
    if (in.readableBytes() < 10) {
      return -1;
    }
    int comma = in.indexOf(start, Math.min(in.writerIndex(), start + 12), (byte) ',');
    if (comma < 0) {
      throw new MalformedPacketException("Meitrack: толгойд таслал алга");
    }
    String digits = in.toString(start + 3, comma - start - 3, StandardCharsets.US_ASCII);
    int length;
    try {
      length = Integer.parseInt(digits);
    } catch (NumberFormatException e) {
      throw new MalformedPacketException("Meitrack: урт '" + digits + "'");
    }
    int total = comma - start + length;
    if (length < 6 || total > MAX_FRAME) {
      throw new MalformedPacketException("Meitrack: урт " + length);
    }
    return in.readableBytes() >= total ? total : -1;
  }

  /** Шалгасан фрейм. {@code data}: команд ба таслалын дараахаас {@code *} хүртэл. */
  @SuppressWarnings("ArrayRecordComponent") // харьцуулахгүй, зөвхөн уншина
  public record Frame(String prefix, char flag, String imei, String command, byte[] data) {}

  /** Бүтэн фрейм ({@link #frameLength}): толгой, {@code \r\n}, checksum-ийг шалгана. */
  public static Frame read(byte[] f) {
    if (f.length < 10 + 5) {
      throw new MalformedPacketException("Meitrack: богино");
    }
    String prefix = new String(f, 0, 2, StandardCharsets.US_ASCII);
    if (!prefix.equals("$$") && !prefix.equals("@@")) {
      throw new MalformedPacketException("Meitrack: толгой " + prefix);
    }
    int star = f.length - 5;
    if (f[star] != '*' || f[f.length - 2] != '\r' || f[f.length - 1] != '\n') {
      throw new MalformedPacketException("Meitrack: төгсгөл *XX\\r\\n биш");
    }
    String given = new String(f, star + 1, 2, StandardCharsets.US_ASCII);
    if (!given.equalsIgnoreCase(checksum(f, star + 1))) {
      throw new MalformedPacketException("Meitrack: checksum " + given);
    }
    int first = indexOf(f, 0);
    int second = first < 0 ? -1 : indexOf(f, first + 1);
    if (second < 0 || second + 4 > star || (f[second + 4] != ',' && second + 4 != star)) {
      throw new MalformedPacketException("Meitrack: IMEI/команд");
    }
    String imei = new String(f, first + 1, second - first - 1, StandardCharsets.US_ASCII);
    if (imei.isEmpty() || !imei.chars().allMatch(Character::isDigit)) {
      throw new MalformedPacketException("Meitrack: IMEI '" + imei + "'");
    }
    String command = new String(f, second + 1, 3, StandardCharsets.US_ASCII);
    int from = Math.min(second + 5, star);
    byte[] data = Arrays.copyOfRange(f, from, star);
    return new Frame(prefix, (char) f[2], imei, command, data);
  }

  private static int indexOf(byte[] f, int from) {
    for (int i = from; i < f.length; i++) {
      if (f[i] == ',') {
        return i;
      }
    }
    return -1;
  }

  /** {@code AAA}-ийн өгөгдлийн талбарууд (Traccar-ийн загварын дагуу ≥ 17 талбар, координат). */
  public static void checkAaa(Frame frame) {
    String[] f = new String(frame.data(), StandardCharsets.US_ASCII).split(",", -1);
    if (f.length < 17) {
      throw new MalformedPacketException("Meitrack AAA: талбар " + f.length);
    }
    try {
      Integer.parseInt(f[0]);
      double lat = Double.parseDouble(f[1]);
      double lon = Double.parseDouble(f[2]);
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || f[3].length() != 12) {
        throw new MalformedPacketException("Meitrack AAA: координат/цаг");
      }
    } catch (NumberFormatException e) {
      throw new MalformedPacketException("Meitrack AAA: тоо биш");
    }
    if (!f[4].equals("A") && !f[4].equals("V")) {
      throw new MalformedPacketException("Meitrack AAA: хүчинтэй эсэх");
    }
  }

  /** {@code CCC}-ийн бичлэгийн тоо (толгойн дараа бүхэл 52 байт). */
  public static int cccRecords(Frame frame) {
    int body = frame.data().length - CCC_HEADER;
    if (body <= 0 || body % RECORD != 0) {
      throw new MalformedPacketException("Meitrack CCC: өгөгдөл " + frame.data().length);
    }
    return body / RECORD;
  }

  /** Серверийн {@code CCC} хариуны тоо. */
  public static int cccAckCount(Frame frame) {
    try {
      return Integer.parseInt(new String(frame.data(), StandardCharsets.US_ASCII));
    } catch (NumberFormatException e) {
      throw new MalformedPacketException("Meitrack: CCC хариу");
    }
  }
}
