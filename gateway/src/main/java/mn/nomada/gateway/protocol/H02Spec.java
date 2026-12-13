package mn.nomada.gateway.protocol;

import io.netty.buffer.Unpooled;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandler;
import io.netty.handler.codec.string.StringEncoder;
import java.nio.charset.StandardCharsets;
import java.util.HexFormat;
import org.jspecify.annotations.Nullable;
import org.traccar.BaseProtocolDecoder;
import org.traccar.protocol.H02FrameDecoder;
import org.traccar.protocol.H02ProtocolDecoder;

/**
 * H02 (Sinotrack, «HQ»): текст {@code *HQ,<id>,V1,…#} эсвэл 32/45 байт хоёртын {@code $…}. Тусдаа
 * нэвтрэлт байхгүй — мессеж бүр id-тай. Checksum байхгүй тул зөвхөн бүтцийг шалгана. Өгөгдөлд ACK
 * хүлээдэггүй (Traccar зөвхөн heartbeat-д хариулдаг; {@code h02.ack} тохиргоо — R12 — унтраалттай).
 */
public final class H02Spec implements ProtocolSpec {

  private static final int BINARY_SHORT = 32;
  private static final int BINARY_LONG = 45;
  private static final int ID_BYTES = 5;

  @Override
  public String getName() {
    return "h02";
  }

  @Override
  public int defaultPort() {
    return 5013;
  }

  @Override
  public ChannelHandler newFrameDecoder() {
    return new H02FrameDecoder(0); // 0: хоёртын мессежийн уртыг эхний фреймээс тогтооно
  }

  @Override
  public ChannelHandler newEncoder() {
    return new StringEncoder(StandardCharsets.US_ASCII);
  }

  @Override
  public BaseProtocolDecoder newProtocolDecoder() {
    return new H02ProtocolDecoder(this);
  }

  @Override
  public @Nullable String checkIntegrity(Channel channel, byte[] frame) {
    if (frame.length == 0) {
      return "хоосон фрейм";
    }
    return switch (frame[0]) {
      case '*' -> frame[frame.length - 1] == '#' ? null : "текст мессеж '#'-ээр төгсөөгүй";
      case '$', 'X' ->
          frame.length == BINARY_SHORT || frame.length == BINARY_LONG
              ? null
              : "хоёртын мессежийн урт " + frame.length;
      default -> "танигдаагүй маркер 0x" + Integer.toHexString(frame[0] & 0xFF);
    };
  }

  /** Текст: 2 дахь талбар; хоёртын: маркерын дараах 5 байт hex (Traccar-ийн decodeBinary). */
  @Override
  public @Nullable String identifier(byte[] frame) {
    if (frame.length > 0 && frame[0] == '*') {
      String[] fields = new String(frame, StandardCharsets.US_ASCII).split(",", 3);
      return fields.length >= 3 && !fields[1].isEmpty() ? fields[1] : null;
    }
    if (frame.length == BINARY_SHORT || frame.length == BINARY_LONG) {
      return HexFormat.of().formatHex(frame, 1, 1 + ID_BYTES);
    }
    return null;
  }

  /** Тусдаа нэвтрэлтийн фрейм байхгүй: анхны фреймийн өгөгдлийг хаяхгүй. */
  @Override
  public boolean isLogin(byte[] frame) {
    return false;
  }

  /** Өгөгдөлд ACK байхгүй: хоосон «хариу» — холболт үлдэнэ, юу ч илгээхгүй (ADR-0009). */
  @Override
  public @Nullable Object parseErrorAck(Channel channel, byte[] frame) {
    return Unpooled.EMPTY_BUFFER;
  }

  @Override
  public boolean isKeepalive(byte[] frame) {
    return false; // HTBT-д Traccar төлөвийн бичлэг гаргадаг
  }
}
