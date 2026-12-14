package mn.nomada.gateway.protocol;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.ByteBufUtil;
import io.netty.buffer.Unpooled;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandler;
import io.netty.handler.codec.string.StringEncoder;
import java.net.SocketAddress;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Set;
import org.jspecify.annotations.Nullable;
import org.traccar.BaseProtocolDecoder;
import org.traccar.helper.Checksum;
import org.traccar.protocol.MeitrackFrameDecoder;
import org.traccar.protocol.MeitrackProtocolDecoder;

/**
 * Meitrack (T1, T3, T333, T366/T366G, MVT100/340/380/600/800, P88L, TC68 г.м.): {@code
 * $$<flag><урт>,<IMEI>,<команд>,…*<checksum>\r\n}. Урт нь эхний таслалаас {@code \r\n} хүртэл.
 * Checksum = {@code *}-ийг оролцуулсан бүх байтын нийлбэр mod 256, hex (Traccar-ийн бодит жишээ
 * таарсан). Команд: {@code AAA} — бодит цагийн текст байршил (хариугүй); {@code CCC} — хуучин
 * хоёртын blackbox (Traccar {@code @@…,CCC,<тоо>*} хариулна); {@code CCE} — шинэ хоёртын blackbox
 * (Traccar хариулдаггүй); {@code AAC} — Traccar хариулна. Пакет бүр IMEI-тэй, тусдаа нэвтрэлтгүй.
 *
 * <p>Зураг ({@code D03} мэдэгдэл, {@code D00} хэсэг) Шат 0-д татахгүй: decoder-т өгөхгүй тул
 * gateway зураг хүсэхгүй; түүхий пакет raw.packets-д хадгалагдана.
 */
public final class MeitrackSpec implements ProtocolSpec {

  /** {@code *XX\r\n}. */
  private static final int TRAILER = 5;

  private static final int IMEI_LENGTH = 15;

  /** Traccar-ийн {@code decodeBinaryC}: IMEI-ийн дараах толгой (таслал, команд, …). */
  private static final int CCC_HEADER = 1 + 3 + 1 + 2 + 2 + 4;

  private static final int CCC_RECORD = 0x34;

  static final Set<String> PHOTO = Set.of("D00", "D03");

  @Override
  public String getName() {
    return "meitrack";
  }

  @Override
  public int defaultPort() {
    return 5020;
  }

  @Override
  public ChannelHandler newFrameDecoder() {
    return new MeitrackFrameDecoder();
  }

  @Override
  public ChannelHandler newEncoder() {
    return new StringEncoder(StandardCharsets.US_ASCII);
  }

  @Override
  public BaseProtocolDecoder newProtocolDecoder() {
    return new MeitrackProtocolDecoder(this) {
      @Override
      protected @Nullable Object decode(Channel channel, SocketAddress remoteAddress, Object msg)
          throws Exception {
        if (PHOTO.contains(command(head((ByteBuf) msg)))) {
          return null; // Шат 0: зураг татахгүй (raw.packets-д эх пакет бий)
        }
        return super.decode(channel, remoteAddress, msg);
      }
    };
  }

  /** Командыг таних хэмжээний эхлэл (толгой + IMEI ≈ 30 байт) — бүх фреймийг хуулахгүй. */
  static byte[] head(ByteBuf buf) {
    return ByteBufUtil.getBytes(buf, buf.readerIndex(), Math.min(buf.readableBytes(), 64));
  }

  /** Хоёр дахь таслалын дараах 3 тэмдэгт ({@code AAA}, {@code CCE} г.м.), эсвэл хоосон. */
  public static String command(byte[] frame) {
    int first = indexOf(frame, (byte) ',', 0);
    int second = first < 0 ? -1 : indexOf(frame, (byte) ',', first + 1);
    if (second < 0 || second + 4 > frame.length) {
      return "";
    }
    return new String(frame, second + 1, 3, StandardCharsets.US_ASCII);
  }

  static int indexOf(byte[] frame, byte value, int from) {
    for (int i = from; i < frame.length; i++) {
      if (frame[i] == value) {
        return i;
      }
    }
    return -1;
  }

  @Override
  public @Nullable String checkIntegrity(Channel channel, byte[] frame) {
    if (frame.length < 10 + TRAILER) {
      return "богино фрейм: " + frame.length;
    }
    if (frame[0] != '$' || frame[1] != '$') {
      return "толгой $$ биш";
    }
    int star = frame.length - TRAILER;
    if (frame[star] != '*' || frame[frame.length - 2] != '\r' || frame[frame.length - 1] != '\n') {
      return "төгсгөл *XX\\r\\n биш";
    }
    int expected = hex(frame, star + 1);
    if (expected < 0) {
      return "checksum hex биш";
    }
    int actual = 0;
    for (int i = 0; i <= star; i++) {
      actual += frame[i] & 0xFF;
    }
    actual &= 0xFF;
    return expected == actual
        ? null
        : String.format(Locale.ROOT, "checksum 0x%02X ≠ тооцсон 0x%02X", expected, actual);
  }

  /** Хоёр тэмдэгт hex (том/жижиг үсэг), эсвэл -1. */
  static int hex(byte[] frame, int offset) {
    int high = Character.digit(frame[offset], 16);
    int low = Character.digit(frame[offset + 1], 16);
    return high < 0 || low < 0 ? -1 : high << 4 | low;
  }

  /**
   * Эхний ба хоёр дахь таслалын хоорондох цифр (ихэвчлэн 15 оронтой IMEI; Traccar текстэд {@code
   * d+}).
   */
  @Override
  public @Nullable String identifier(byte[] frame) {
    int first = indexOf(frame, (byte) ',', 0);
    int second = first < 0 ? -1 : indexOf(frame, (byte) ',', first + 1);
    if (second <= first + 1 || second - first - 1 > IMEI_LENGTH) {
      return null;
    }
    String imei = new String(frame, first + 1, second - first - 1, StandardCharsets.US_ASCII);
    return imei.chars().allMatch(Character::isDigit) ? imei : null;
  }

  /** Тусдаа нэвтрэлтийн фрейм байхгүй: анхны фреймийн өгөгдлийг хаяхгүй. */
  @Override
  public boolean isLogin(byte[] frame) {
    return false;
  }

  /**
   * {@code AAA}: 1 бичлэг; {@code CCE}: толгойн бичлэгийн тоо (u16 LE). Traccar цөөн гаргавал
   * PARSE_ERROR тэмдэглэнэ (raw хадгалагдсан).
   */
  @Override
  public int expectedRecords(Channel channel, byte[] frame) {
    return switch (command(frame)) {
      case "AAA" -> 1;
      case "CCE" -> {
        int offset = indexOf(frame, (byte) ',', 0) + 1 + IMEI_LENGTH + 1 + 3 + 1 + 4;
        yield offset + 2 <= frame.length
            ? ByteBuffer.wrap(frame, offset, 2).order(ByteOrder.LITTLE_ENDIAN).getShort() & 0xFFFF
            : -1;
      }
      default -> -1;
    };
  }

  /**
   * ADR-0009: CRC зөв, Traccar задалж чадаагүй. {@code CCC}-д Traccar-ийн хариуг (фреймийн уртаас
   * тооцсон бичлэгийн тоотой) өгнө — төхөөрөмжийн хар хайрцаг гацахгүй. Бусад команд ACK-гүй
   * (хоосон: холболт үлдэнэ, юу ч илгээхгүй).
   */
  @Override
  public @Nullable Object parseErrorAck(Channel channel, byte[] frame) {
    if (!"CCC".equals(command(frame))) {
      return Unpooled.EMPTY_BUFFER;
    }
    String imei = identifier(frame);
    if (imei == null) {
      return Unpooled.EMPTY_BUFFER;
    }
    int body = frame.length - (indexOf(frame, (byte) ',', 0) + 1 + IMEI_LENGTH + CCC_HEADER);
    return cccAck((char) frame[2], imei, Math.max(0, body / CCC_RECORD));
  }

  /** Traccar-ийн {@code MeitrackProtocolDecoder.decodeBinaryC}-ийн хариутай ижил. */
  public static String cccAck(char flag, String imei, int count) {
    String command = "@@" + flag + (27 + count / 10) + "," + imei + ",CCC," + count + "*";
    return command + Checksum.sum(command) + "\r\n";
  }

  @Override
  public boolean isKeepalive(byte[] frame) {
    return false;
  }
}
