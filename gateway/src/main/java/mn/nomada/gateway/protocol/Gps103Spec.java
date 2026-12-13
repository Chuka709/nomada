package mn.nomada.gateway.protocol;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.Unpooled;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandler;
import io.netty.handler.codec.string.StringEncoder;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;
import org.traccar.BaseProtocol;
import org.traccar.BaseProtocolDecoder;
import org.traccar.CharacterDelimiterFrameDecoder;
import org.traccar.protocol.Gps103ProtocolDecoder;

/**
 * GPS103 (Coban/Xexun TK103, TK103B): нэвтрэлт {@code ##,imei:<imei>,A;} → {@code LOAD}; heartbeat
 * {@code <imei>;} → {@code ON}; байршил {@code imei:<imei>,…;}. Checksum байхгүй, өгөгдөлд ACK
 * хүлээдэггүй.
 */
public final class Gps103Spec implements ProtocolSpec {

  /** Traccar-ийн нэвтрэлтийг таних дүрэм ({@code Gps103ProtocolDecoder.decode}). */
  private static final int LOGIN_MAX_LENGTH = 30;

  private static final Pattern IMEI = Pattern.compile("imei:(\\d+)");

  @Override
  public String getName() {
    return "gps103";
  }

  @Override
  public int defaultPort() {
    return 5001;
  }

  @Override
  public ChannelHandler newFrameDecoder() {
    // Traccar-ийн Gps103Protocol-тэй ижил (тусгаарлагчийг үлдээнэ).
    return new CharacterDelimiterFrameDecoder(
        BaseProtocol.MAX_FRAME_LENGTH_LARGE, false, "\r\n", "\n", ";", "*");
  }

  @Override
  public ChannelHandler newEncoder() {
    return new StringEncoder(StandardCharsets.US_ASCII);
  }

  @Override
  public BaseProtocolDecoder newProtocolDecoder() {
    return new Gps103ProtocolDecoder(this);
  }

  @Override
  public @Nullable String checkIntegrity(Channel channel, byte[] frame) {
    return null; // checksum байхгүй
  }

  @Override
  public Object decoderInput(Channel channel, ByteBuf frame) {
    String text = frame.toString(StandardCharsets.UTF_8); // Traccar-ийн StringDecoder-тэй ижил
    frame.release();
    return text;
  }

  @Override
  public @Nullable String identifier(byte[] frame) {
    Matcher matcher = IMEI.matcher(new String(frame, StandardCharsets.ISO_8859_1));
    return matcher.find() ? matcher.group(1) : null;
  }

  @Override
  public boolean isLogin(byte[] frame) {
    return frame.length <= LOGIN_MAX_LENGTH
        && new String(frame, StandardCharsets.ISO_8859_1).contains("imei:");
  }

  /** Өгөгдөлд ACK байхгүй: хоосон «хариу» — холболт үлдэнэ, юу ч илгээхгүй (ADR-0009). */
  @Override
  public @Nullable Object parseErrorAck(Channel channel, byte[] frame) {
    return Unpooled.EMPTY_BUFFER;
  }

  /** {@code <imei>;} heartbeat, эсвэл зөвхөн мөр шилжүүлэг (тусгаарлагчийн үлдэгдэл). */
  @Override
  public boolean isKeepalive(byte[] frame) {
    String text = new String(frame, StandardCharsets.ISO_8859_1).strip();
    return text.isEmpty() || text.matches("\\d+;?");
  }
}
