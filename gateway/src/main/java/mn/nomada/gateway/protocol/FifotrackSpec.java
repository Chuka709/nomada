package mn.nomada.gateway.protocol;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.ByteBufUtil;
import io.netty.buffer.Unpooled;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandler;
import io.netty.handler.codec.string.StringEncoder;
import java.net.SocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.Set;
import org.jspecify.annotations.Nullable;
import org.traccar.BaseProtocolDecoder;
import org.traccar.helper.Checksum;
import org.traccar.protocol.FifotrackFrameDecoder;
import org.traccar.protocol.FifotrackProtocolDecoder;

/**
 * Fifotrack (A100, A300, A600, Q1, Q2 г.м.): {@code $$<урт>,<IMEI>,<index>,<команд>,…*<checksum>} +
 * {@code \r\n} (frame decoder тусгаарлагчийг хасна). Checksum = {@code *}-ээс өмнөх байтын XOR, hex
 * (Traccar-ийн бодит жишээ таарсан). Команд: {@code A00}/{@code A01} — байршил (Traccar
 * хариулдаггүй); {@code A03} — шинэ формат (Traccar {@code ##…,<index>,A03,<цаг>*} хариулна);
 * {@code B…} — командын хариу. Пакет бүр IMEI-тэй, тусдаа нэвтрэлтгүй.
 *
 * <p>Зураг ({@code D05} мэдэгдэл, {@code D06} хэсэг) Шат 0-д татахгүй: decoder-т өгөхгүй тул
 * gateway зураг хүсэхгүй; түүхий пакет raw.packets-д хадгалагдана.
 */
public final class FifotrackSpec implements ProtocolSpec {

  /** {@code *XX}. */
  private static final int TRAILER = 3;

  private static final DateTimeFormatter TIME =
      DateTimeFormatter.ofPattern("yyMMddHHmmss").withZone(ZoneOffset.UTC);

  static final Set<String> PHOTO = Set.of("D05", "D06");

  static final Set<String> LOCATION = Set.of("A00", "A01", "A03");

  @Override
  public String getName() {
    return "fifotrack";
  }

  @Override
  public int defaultPort() {
    return 5124;
  }

  @Override
  public ChannelHandler newFrameDecoder() {
    return new FifotrackFrameDecoder();
  }

  @Override
  public ChannelHandler newEncoder() {
    return new StringEncoder(StandardCharsets.US_ASCII);
  }

  @Override
  public BaseProtocolDecoder newProtocolDecoder() {
    return new FifotrackProtocolDecoder(this) {
      @Override
      protected @Nullable Object decode(Channel channel, SocketAddress remoteAddress, Object msg)
          throws Exception {
        ByteBuf buf = (ByteBuf) msg;
        byte[] head =
            ByteBufUtil.getBytes(buf, buf.readerIndex(), Math.min(buf.readableBytes(), 64));
        if (PHOTO.contains(field(head, 3))) {
          return null; // Шат 0: зураг татахгүй (raw.packets-д эх пакет бий)
        }
        return super.decode(channel, remoteAddress, msg);
      }
    };
  }

  /**
   * Таслалаар тусгаарласан {@code index}-р талбар (0: {@code $$урт}), команд бол эхний 3 тэмдэгт.
   * Олдохгүй бол хоосон.
   */
  static String field(byte[] frame, int index) {
    int start = 0;
    for (int i = 0; i < index; i++) {
      int comma = MeitrackSpec.indexOf(frame, (byte) ',', start);
      if (comma < 0) {
        return "";
      }
      start = comma + 1;
    }
    int end = MeitrackSpec.indexOf(frame, (byte) ',', start);
    if (end < 0) {
      end = frame.length;
    }
    if (index == 3) {
      end = Math.min(end, start + 3);
    }
    return new String(frame, start, end - start, StandardCharsets.US_ASCII);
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
    if (frame[star] != '*') {
      return "төгсгөл *XX биш";
    }
    int expected = MeitrackSpec.hex(frame, star + 1);
    if (expected < 0) {
      return "checksum hex биш";
    }
    int actual = 0;
    for (int i = 0; i < star; i++) {
      actual ^= frame[i] & 0xFF;
    }
    return expected == actual
        ? null
        : String.format(Locale.ROOT, "checksum 0x%02X ≠ тооцсон 0x%02X", expected, actual);
  }

  @Override
  public @Nullable String identifier(byte[] frame) {
    String imei = field(frame, 1);
    return !imei.isEmpty() && imei.chars().allMatch(Character::isDigit) ? imei : null;
  }

  /** Тусдаа нэвтрэлтийн фрейм байхгүй: анхны фреймийн өгөгдлийг хаяхгүй. */
  @Override
  public boolean isLogin(byte[] frame) {
    return false;
  }

  /** Байршлын мессеж 1 бичлэгтэй; Traccar задалж чадаагүй бол PARSE_ERROR тэмдэглэнэ. */
  @Override
  public int expectedRecords(Channel channel, byte[] frame) {
    return LOCATION.contains(field(frame, 3)) ? 1 : -1;
  }

  /**
   * {@code A03}-ийг Traccar задалж чадаагүй (хариу бичээгүй) — төхөөрөмж хүлээж буй хариуг өгнө.
   */
  @Override
  public @Nullable Object unparsedReply(Channel channel, byte[] frame) {
    return a03Ack(frame);
  }

  /**
   * ADR-0009: CRC зөв, Traccar задалж чадаагүй. {@code A03}-д Traccar-ийн хариу; бусад команд
   * ACK-гүй (хоосон: холболт үлдэнэ, юу ч илгээхгүй).
   */
  @Override
  public @Nullable Object parseErrorAck(Channel channel, byte[] frame) {
    String ack = a03Ack(frame);
    return ack != null ? ack : Unpooled.EMPTY_BUFFER;
  }

  private @Nullable String a03Ack(byte[] frame) {
    String imei = identifier(frame);
    String index = field(frame, 2);
    if (!"A03".equals(field(frame, 3)) || imei == null || index.isEmpty()) {
      return null;
    }
    return response(imei, index + ",A03," + TIME.format(Instant.now()));
  }

  /** Traccar-ийн {@code FifotrackProtocolDecoder.sendResponse}-тэй ижил. */
  static String response(String imei, String content) {
    int length = 1 + imei.length() + 1 + content.length();
    String response = String.format(Locale.ROOT, "##%02d,%s,%s*", length, imei, content);
    return response + Checksum.sum(response) + "\r\n";
  }

  @Override
  public boolean isKeepalive(byte[] frame) {
    return false;
  }
}
