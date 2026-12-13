package mn.nomada.gateway.protocol;

import io.netty.buffer.Unpooled;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandler;
import io.netty.handler.codec.LengthFieldBasedFrameDecoder;
import java.nio.ByteBuffer;
import java.util.Locale;
import org.jspecify.annotations.Nullable;
import org.traccar.BaseProtocol;
import org.traccar.BaseProtocolDecoder;
import org.traccar.helper.Checksum;
import org.traccar.protocol.RuptelaProtocolDecoder;

/**
 * Ruptela (FM-Eco/Pro/Tco): урт u16, payload (IMEI u64, команд u8, …), CRC-16/KERMIT (payload-ыг
 * хамарна, big-endian). Тусдаа нэвтрэлт байхгүй — пакет бүр IMEI-тэй. Traccar CRC шалгадаггүй — ACK
 * хийвэл төхөөрөмж эвдэрсэн пакетаа устгана, тиймээс энд шалгана.
 */
public final class RuptelaSpec implements ProtocolSpec {

  private static final int LENGTH = 2;
  private static final int CRC = 2;
  private static final int COMMAND = LENGTH + 8;
  private static final int RECORDS = 1;
  private static final int EXTENDED_RECORDS = 68;
  private static final int HEARTBEAT = 16;

  /** Traccar-ийн бичлэгийн ACK: урт 2, команд 100, «хүлээн авлаа» 1, CRC. */
  private static final byte[] RECORDS_ACK = {0x00, 0x02, 0x64, 0x01, 0x13, (byte) 0xBC};

  @Override
  public String getName() {
    return "ruptela";
  }

  @Override
  public int defaultPort() {
    return 5046;
  }

  @Override
  public ChannelHandler newFrameDecoder() {
    // Traccar-ийн RuptelaProtocol-тэй ижил: урт нь payload-ын урт, CRC-г нэмж авна.
    return new LengthFieldBasedFrameDecoder(BaseProtocol.MAX_FRAME_LENGTH, 0, LENGTH, CRC, 0);
  }

  @Override
  public BaseProtocolDecoder newProtocolDecoder() {
    return new RuptelaProtocolDecoder(this);
  }

  @Override
  public @Nullable String checkIntegrity(Channel channel, byte[] frame) {
    if (frame.length < COMMAND + 1 + CRC) {
      return "богино фрейм: " + frame.length;
    }
    ByteBuffer buf = ByteBuffer.wrap(frame);
    int length = buf.getShort(0) & 0xFFFF;
    if (length != frame.length - LENGTH - CRC) {
      return "уртын талбар " + length + " ≠ " + (frame.length - LENGTH - CRC);
    }
    int expected = buf.getShort(frame.length - CRC) & 0xFFFF;
    int actual = Checksum.crc16(Checksum.CRC16_KERMIT, ByteBuffer.wrap(frame, LENGTH, length));
    return expected == actual
        ? null
        : String.format(Locale.ROOT, "CRC 0x%04x ≠ тооцсон 0x%04x", expected, actual);
  }

  /** Тусдаа нэвтрэлтийн фрейм байхгүй: анхны фреймийн өгөгдлийг хаяхгүй. */
  @Override
  public boolean isLogin(byte[] frame) {
    return false;
  }

  @Override
  public @Nullable Object parseErrorAck(Channel channel, byte[] frame) {
    int command = frame.length > COMMAND ? frame[COMMAND] & 0xFF : -1;
    return command == RECORDS || command == EXTENDED_RECORDS
        ? Unpooled.wrappedBuffer(RECORDS_ACK.clone())
        : null;
  }

  /** Heartbeat (команд 16): Traccar хариулна, өгөгдөлгүй — raw.packets-д бичихгүй. */
  @Override
  public boolean isKeepalive(byte[] frame) {
    return frame.length > COMMAND && (frame[COMMAND] & 0xFF) == HEARTBEAT;
  }
}
