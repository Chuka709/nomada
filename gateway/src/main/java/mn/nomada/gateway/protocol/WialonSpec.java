package mn.nomada.gateway.protocol;

import io.netty.buffer.ByteBuf;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandler;
import io.netty.handler.codec.LineBasedFrameDecoder;
import io.netty.handler.codec.string.StringEncoder;
import io.netty.util.AttributeKey;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;
import org.traccar.BaseProtocol;
import org.traccar.BaseProtocolDecoder;
import org.traccar.protocol.WialonProtocolDecoder;

/**
 * Wialon IPS (TCP, текст, мөр бүр {@code \r\n}). 2.0 хувилбарт {@code #L# #D# #SD# #B#} мессеж
 * CRC-16/ARC-аар төгсөнө ({@code #X#}-ийн дараах текст + CRC-ийн өмнөх тусгаарлагч, hex).
 * Хувилбарыг нэвтрэлтээс ({@code #L#2.0;…}) холболт дээр тогтооно; 1.1-д CRC байхгүй.
 *
 * <p>Traccar CRC шалгадаггүй бөгөөд {@code #B#}-ийн CRC-г бичлэг гэж тоолж {@code #AB#}-д нэгээр
 * илүү тоо буцаадаг — тиймээс CRC-г шалгасны дараа decoder-т CRC-гүй мөр өгнө.
 */
public final class WialonSpec implements ProtocolSpec {

  /** Холболт 2.0 (CRC-тэй) хувилбараар нэвтэрсэн эсэх. */
  static final AttributeKey<Boolean> VERSION_2 = AttributeKey.valueOf("nomada.wialon.v2");

  /**
   * CRC-тэй мессеж. {@code #L#}-д ч CRC байдаг ч шалгахгүй (зөвхөн хасна): өгөгдөлгүй, IMEI-г
   * registry шалгана, Traccar-ийн бодит нэвтрэлтийн жишээний CRC таардаггүй.
   */
  private static final Set<String> WITH_CRC = Set.of("L", "D", "SD", "B");

  private static final Set<String> CHECKED = Set.of("D", "SD", "B");
  private static final Pattern VERSION = Pattern.compile("\\d+\\.\\d+");
  private static final Pattern HEX = Pattern.compile("(?:0[xX])?[0-9A-Fa-f]{1,4}");

  @Override
  public String getName() {
    return "wialon";
  }

  @Override
  public int defaultPort() {
    return 5039;
  }

  @Override
  public ChannelHandler newFrameDecoder() {
    return new LineBasedFrameDecoder(BaseProtocol.MAX_FRAME_LENGTH_LARGE);
  }

  @Override
  public ChannelHandler newEncoder() {
    return new StringEncoder(StandardCharsets.UTF_8);
  }

  @Override
  public BaseProtocolDecoder newProtocolDecoder() {
    return new WialonProtocolDecoder(this);
  }

  /** Задалсан мөр: төрөл, агуулга (CRC-тэй), CRC-ийн өмнөх тусгаарлагчийн байрлал. */
  private record Line(String prefix, String type, String content, int crcAt) {}

  private static @Nullable Line parse(String text) {
    int start = text.indexOf('#');
    int typeEnd = start < 0 ? -1 : text.indexOf('#', start + 1);
    if (typeEnd < 0) {
      return null;
    }
    String type = text.substring(start + 1, typeEnd);
    String content = text.substring(typeEnd + 1);
    int crcAt = content.lastIndexOf(type.equals("B") ? '|' : ';');
    return new Line(text.substring(0, typeEnd + 1), type, content, crcAt);
  }

  @Override
  public @Nullable String checkIntegrity(Channel channel, byte[] frame) {
    // Бүтцийн тэмдэгтүүд (#, ;, |, hex) ASCII — ISO-8859-1-ээр байт ↔ тэмдэгт 1:1, CRC-г эх
    // байтаар.
    Line line = parse(new String(frame, StandardCharsets.ISO_8859_1));
    if (line == null) {
      return null; // Traccar-ийн загвартай таарахгүй бол decoder өөрөө алгасна
    }
    if (line.type().equals("L")) {
      String first = line.content().split(";", -1)[0];
      channel.attr(VERSION_2).set(VERSION.matcher(first).matches() && !first.startsWith("1."));
    }
    if (!Boolean.TRUE.equals(channel.attr(VERSION_2).get()) || !CHECKED.contains(line.type())) {
      return null;
    }
    if (line.crcAt() < 0) {
      return "CRC алга (#" + line.type() + "#)";
    }
    String crcText = line.content().substring(line.crcAt() + 1);
    if (!HEX.matcher(crcText).matches()) {
      return "CRC hex биш: '" + crcText + "'";
    }
    int expected =
        Integer.parseInt(
            crcText.startsWith("0x") || crcText.startsWith("0X") ? crcText.substring(2) : crcText,
            16);
    int bodyStart = line.prefix().length();
    int computed = crc16Arc(frame, bodyStart, line.crcAt() + 1);
    return expected == computed
        ? null
        : String.format(Locale.ROOT, "CRC 0x%04X ≠ тооцсон 0x%04X", expected, computed);
  }

  /** 2.0 эсэхийг CRC нь таарч байгаагаар таньна: анх задрахын өмнө CRC-г нь шалгасан. */
  @Override
  public void restore(Channel channel, byte[] frame) {
    channel.attr(VERSION_2).set(true);
    Line line = parse(new String(frame, StandardCharsets.ISO_8859_1));
    if (line == null || !CHECKED.contains(line.type()) || checkIntegrity(channel, frame) != null) {
      channel.attr(VERSION_2).set(false);
    }
  }

  @Override
  public Object decoderInput(Channel channel, ByteBuf frame) {
    String text = frame.toString(StandardCharsets.UTF_8);
    frame.release();
    Line line = parse(text);
    if (line == null
        || !Boolean.TRUE.equals(channel.attr(VERSION_2).get())
        || !WITH_CRC.contains(line.type())
        || line.crcAt() < 0) {
      return text;
    }
    // CRC шалгагдсан — decoder-т CRC-гүй: #B#-д тусгаарлагчтай хамт, бусдад ";"-г үлдээнэ.
    int end = line.type().equals("B") ? line.crcAt() : line.crcAt() + 1;
    return line.prefix() + line.content().substring(0, end);
  }

  @Override
  public boolean isKeepalive(byte[] frame) {
    String text = new String(frame, StandardCharsets.US_ASCII);
    return text.startsWith("#P#");
  }

  @Override
  public int expectedRecords(Channel channel, byte[] frame) {
    Line line = parse(new String(frame, StandardCharsets.ISO_8859_1));
    if (line == null) {
      return -1;
    }
    boolean v2 = Boolean.TRUE.equals(channel.attr(VERSION_2).get());
    return switch (line.type()) {
      case "D", "SD" -> 1;
      case "B" -> {
        String content =
            v2 && line.crcAt() >= 0 ? line.content().substring(0, line.crcAt()) : line.content();
        // Traccar-ийн split("\\|")-тэй ижил: төгсгөлийн хоосон хэсгийг тоолохгүй.
        yield content.isEmpty() ? 0 : content.split("\\|").length;
      }
      default -> -1;
    };
  }

  @Override
  public @Nullable Object unparsedReply(Channel channel, byte[] frame) {
    Line line = parse(new String(frame, StandardCharsets.ISO_8859_1));
    // Wialon IPS: «-1» — пакетын бүтэц буруу (төхөөрөмж дахин илгээхгүй; raw Kafka-д хадгалагдсан).
    return line != null && (line.type().equals("D") || line.type().equals("SD"))
        ? "#A" + line.type() + "#-1\r\n"
        : null;
  }

  @Override
  public @Nullable Object parseErrorAck(Channel channel, byte[] frame) {
    Line line = parse(new String(frame, StandardCharsets.ISO_8859_1));
    if (line == null) {
      return null;
    }
    return switch (line.type()) {
      case "D", "SD" -> "#A" + line.type() + "#-1\r\n";
      case "B" -> "#AB#" + Math.max(expectedRecords(channel, frame), 0) + "\r\n";
      default -> null;
    };
  }

  /** CRC-16/ARC (IBM): poly 0xA001 reflected, init 0, UTF-8 байтаар. */
  public static int crc16Arc(String text) {
    byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
    return crc16Arc(bytes, 0, bytes.length);
  }

  static int crc16Arc(byte[] data, int offset, int length) {
    int crc = 0;
    for (int i = offset; i < offset + length; i++) {
      crc ^= data[i] & 0xFF;
      for (int bit = 0; bit < 8; bit++) {
        crc = (crc & 1) != 0 ? (crc >>> 1) ^ 0xA001 : crc >>> 1;
      }
    }
    return crc;
  }
}
