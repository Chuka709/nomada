package mn.nomada.gateway.protocol;

import io.netty.channel.Channel;
import io.netty.channel.ChannelHandler;
import java.nio.ByteBuffer;
import org.jspecify.annotations.Nullable;
import org.traccar.BaseProtocolDecoder;
import org.traccar.helper.Checksum;
import org.traccar.protocol.TeltonikaFrameDecoder;
import org.traccar.protocol.TeltonikaProtocolDecoder;

/**
 * Teltonika TCP (codec 8/8E/16/12/13). Нэвтрэлт: 2 байт урт + IMEI → 1 байт. Өгөгдөл: 4 байт тэг, 4
 * байт урт, өгөгдөл, 4 байт CRC-16/IBM. Traccar CRC шалгадаггүй — эвдэрсэн пакетын бичлэгийн тоог
 * ACK хийвэл төхөөрөмж зөв өгөгдлөө устгана, тиймээс энд шалгана.
 */
public final class TeltonikaSpec implements ProtocolSpec {

  private static final int HEADER = 8;
  private static final int CRC = 4;

  @Override
  public String getName() {
    return "teltonika";
  }

  @Override
  public int defaultPort() {
    return 5027;
  }

  @Override
  public ChannelHandler newFrameDecoder() {
    return new TeltonikaFrameDecoder();
  }

  @Override
  public BaseProtocolDecoder newProtocolDecoder() {
    return new TeltonikaProtocolDecoder(this, false);
  }

  @Override
  public @Nullable String checkIntegrity(Channel channel, byte[] frame) {
    if (isKeepalive(frame) || isLogin(frame)) {
      return null;
    }
    if (frame.length < HEADER + CRC) {
      return "богино фрейм: " + frame.length;
    }
    ByteBuffer buf = ByteBuffer.wrap(frame);
    int length = buf.getInt(4);
    if (length != frame.length - HEADER - CRC) {
      return "уртын талбар " + length + " ≠ " + (frame.length - HEADER - CRC);
    }
    int expected = buf.getInt(frame.length - CRC);
    int actual = Checksum.crc16(Checksum.CRC16_IBM, ByteBuffer.wrap(frame, HEADER, length));
    return expected == actual
        ? null
        : String.format("CRC 0x%04x ≠ тооцсон 0x%04x", expected & 0xFFFF_FFFFL, actual);
  }

  @Override
  public boolean isKeepalive(byte[] frame) {
    return frame.length == 1 && frame[0] == (byte) 0xFF;
  }

  private static boolean isLogin(byte[] frame) {
    return frame.length >= 2 && (frame[0] != 0 || frame[1] != 0);
  }
}
