package mn.nomada.sim.wialon;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import mn.nomada.sim.proto.Coordinates;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.MalformedPacketException;

/**
 * Wialon IPS 2.0 (текст, мөр бүр {@code \r\n}-ээр төгсөнө).
 *
 * <ul>
 *   <li>{@code #L#2.0;IMEI;нууц үг;CRC} → {@code #AL#1}
 *   <li>{@code #D#огноо;цаг;өргөрөг;N/S;уртраг;E/W;хурд;чиглэл;өндөр;дагуул;HDOP;оролт;гаралт;ADC;
 *       ibutton;параметрүүд;CRC} → {@code #AD#1}
 *   <li>{@code #B#бичлэг|бичлэг|…|CRC} (хар хайрцаг) → {@code #AB#тоо}
 * </ul>
 *
 * CRC: CRC-16/ARC, {@code #X#}-ийн дараах текст + CRC-ийн өмнөх тусгаарлагч ({@code ;} эсвэл {@code
 * |}), UTF-8 байтаар; 4 оронтой том үсгийн hex.
 */
public final class WialonCodec {
  public static final String VERSION = "2.0";

  /** Бичлэгийн талбарын тоо (#D#-д CRC-ээс бусад). */
  public static final int RECORD_FIELDS = 16;

  private WialonCodec() {}

  public static int crc16(String text) {
    int crc = 0;
    for (byte x : text.getBytes(StandardCharsets.UTF_8)) {
      crc ^= x & 0xFF;
      for (int bit = 0; bit < 8; bit++) {
        crc = (crc & 1) != 0 ? (crc >>> 1) ^ 0xA001 : crc >>> 1;
      }
    }
    return crc;
  }

  private static String hex(int crc) {
    return String.format(Locale.ROOT, "%04X", crc);
  }

  public static String login(String imei, String password) {
    String body = VERSION + ";" + imei + ";" + password + ";";
    return "#L#" + body + hex(crc16(body)) + "\r\n";
  }

  public static String data(Fix f) {
    String body = record(f) + ";";
    return "#D#" + body + hex(crc16(body)) + "\r\n";
  }

  public static String blackBox(List<Fix> fixes) {
    List<String> records = new ArrayList<>(fixes.size());
    for (Fix f : fixes) {
      records.add(record(f));
    }
    return blackBoxRecords(records);
  }

  /** Бэлэн бичлэгүүдээс (CRC-гүй, 16 талбар) {@code #B#} мөр — дахин тоглуулалтад. */
  public static String blackBoxRecords(List<String> records) {
    StringBuilder body = new StringBuilder();
    for (String r : records) {
      body.append(r).append('|');
    }
    return "#B#" + body + hex(crc16(body.toString())) + "\r\n";
  }

  /** CRC-гүй нэг бичлэг (16 талбар). */
  static String record(Fix f) {
    ZonedDateTime t = Instant.ofEpochMilli(f.timeMs()).atZone(ZoneOffset.UTC);
    return String.format(
        Locale.ROOT,
        "%02d%02d%02d;%02d%02d%02d;%s;%s;%s;%s;%d;%d;%d;%d;%s;NA;NA;;NA;%s",
        t.getDayOfMonth(),
        t.getMonthValue(),
        t.getYear() % 100,
        t.getHour(),
        t.getMinute(),
        t.getSecond(),
        degreesMinutes(Math.abs(f.lat()), 2),
        f.lat() >= 0 ? "N" : "S",
        degreesMinutes(Math.abs(f.lon()), 3),
        f.lon() >= 0 ? "E" : "W",
        f.speedKmh(),
        Math.floorMod(f.heading(), 360),
        f.altitude(),
        f.satellites(),
        "0.9",
        String.format(
            Locale.ROOT,
            "pwr_ext:2:%.2f,ign:1:%d,odo:1:%d,gsm:1:%d",
            f.voltageMv() / 1000.0,
            f.ignition() ? 1 : 0,
            f.odometerMeters(),
            f.gsmSignal()));
  }

  /** {@code DDMM.MMMM} (өргөрөг) эсвэл {@code DDDMM.MMMM} (уртраг). */
  static String degreesMinutes(double degrees, int degreeDigits) {
    return Coordinates.degreesMinutes(degrees, degreeDigits);
  }

  /**
   * Задалсан мессеж: төрөл ({@code L}, {@code D}, {@code SD}, {@code B}) ба бичлэгүүд/талбарууд.
   */
  public record Message(String type, List<String[]> records) {
    public Message {
      records = List.copyOf(records);
    }
  }

  /**
   * {@code \r\n}-гүй нэг мөрийг шалгаж задална: төрөл, CRC (2.0), бичлэг бүрийн талбарын тоо.
   * Хуучин (1.1, CRC-гүй) хэлбэрийг хүлээж авахгүй — симулятор 2.0 илгээнэ.
   */
  public static Message parse(String line) {
    if (!line.startsWith("#")) {
      throw new MalformedPacketException("Wialon: '#'-ээр эхлээгүй");
    }
    int typeEnd = line.indexOf('#', 1);
    if (typeEnd < 0) {
      throw new MalformedPacketException("Wialon: төрөл алга");
    }
    String type = line.substring(1, typeEnd);
    String rest = line.substring(typeEnd + 1);
    char separator = type.equals("B") ? '|' : ';';
    int crcAt = rest.lastIndexOf(separator);
    if (crcAt < 0) {
      throw new MalformedPacketException("Wialon: CRC алга");
    }
    String body = rest.substring(0, crcAt + 1);
    int crc;
    try {
      crc = Integer.parseInt(rest.substring(crcAt + 1), 16);
    } catch (NumberFormatException e) {
      throw new MalformedPacketException("Wialon: CRC hex биш", e);
    }
    if (crc != crc16(body)) {
      throw new MalformedPacketException("Wialon: CRC буруу");
    }
    String content = body.substring(0, body.length() - 1);
    List<String[]> records = new ArrayList<>();
    switch (type) {
      case "L" -> {
        String[] f = content.split(";", -1);
        if (f.length != 3) {
          throw new MalformedPacketException("Wialon #L#: 3 талбар (хувилбар;IMEI;нууц үг)");
        }
        records.add(f);
      }
      case "D", "B" -> {
        for (String r : type.equals("B") ? content.split("\\|", -1) : new String[] {content}) {
          String[] f = r.split(";", -1);
          if (f.length != RECORD_FIELDS) {
            throw new MalformedPacketException(
                "Wialon #" + type + "#: бичлэг " + f.length + " талбартай, " + RECORD_FIELDS);
          }
          records.add(f);
        }
      }
      case "SD" -> records.add(content.split(";", -1));
      default -> throw new MalformedPacketException("Wialon: төрөл дэмжигдээгүй #" + type + "#");
    }
    return new Message(type, records);
  }
}
