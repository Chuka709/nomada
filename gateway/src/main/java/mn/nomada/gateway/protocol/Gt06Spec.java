package mn.nomada.gateway.protocol;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.Unpooled;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandler;
import java.util.Locale;
import org.jspecify.annotations.Nullable;
import org.traccar.BaseProtocolDecoder;
import org.traccar.Protocol;
import org.traccar.config.Config;
import org.traccar.model.Command;
import org.traccar.protocol.Gt06FrameDecoder;
import org.traccar.protocol.Gt06ProtocolDecoder;
import org.traccar.protocol.Gt06ProtocolEncoder;
import org.traccar.session.cache.CacheManager;

/**
 * GT06 (Concox) TCP. Фрейм: {@code 78 78 | урт (1) | протокол | агуулга | serial (2) | CRC (2) | 0D
 * 0A} эсвэл урт пакет {@code 79 79 | урт (2) | …}. CRC-ITU (X-25) нь уртаас serial хүртэл. Traccar
 * CRC шалгадаггүй тул энд шалгана. Байршлын пакетад сервер хариу өгдөггүй (ACK нь зөвхөн нэвтрэлт,
 * heartbeat, сэрэмжлүүлэгт) — тэдгээрийг ч Kafka-д бичигдсэний дараа явуулна.
 */
public final class Gt06Spec implements ProtocolSpec {

  private static final int TAIL = 2; // 0D 0A
  private static final int CRC = 2;
  private static final int LOGIN = 0x01;
  private static final int SERIAL = 2;

  @Override
  public String getName() {
    return "gt06";
  }

  @Override
  public int defaultPort() {
    return 5023;
  }

  @Override
  public ChannelHandler newFrameDecoder() {
    return new Gt06FrameDecoder();
  }

  @Override
  public BaseProtocolDecoder newProtocolDecoder() {
    return new Gt06ProtocolDecoder(this);
  }

  @Override
  public @Nullable String checkIntegrity(Channel channel, byte[] frame) {
    if (frame.length < 2 + 1 + 1 + CRC + TAIL) {
      return "богино фрейм: " + frame.length;
    }
    boolean extended;
    if (frame[0] == 0x78 && frame[1] == 0x78) {
      extended = false;
    } else if (frame[0] == 0x79 && frame[1] == 0x79) {
      extended = true;
    } else {
      return String.format("толгой %02x%02x", frame[0], frame[1]);
    }
    if (frame[frame.length - 2] != 0x0D || frame[frame.length - 1] != 0x0A) {
      return "төгсгөл 0D0A биш";
    }
    int lengthBytes = extended ? 2 : 1;
    if ((frame[2 + lengthBytes] & 0xFF) == LOGIN) {
      // Нэвтрэлтэд өгөгдөл алга, IMEI-г registry шалгана. Зарим төхөөрөмж (Traccar-ийн жишээ)
      // уртын талбар/CRC-гүй богино нэвтрэлт илгээдэг — тэднийг хаахгүй.
      return null;
    }
    // Урт нь протоколоос CRC-ийн төгсгөл хүртэл. Зарим төхөөрөмж буруу тоолдог (Traccar-ийн frame
    // decoder 0D0A-аар хайж зөвшөөрдөг) — тиймээс CRC-г фреймийн бодит хилээр шалгана.
    int declared = extended ? u16(frame, 2) : frame[2] & 0xFF;
    int actual = frame.length - 2 - lengthBytes - TAIL;
    int crcIndex = frame.length - TAIL - CRC;
    int expected = u16(frame, crcIndex);
    int computed = crcItu(frame, 2, crcIndex - 2);
    if (expected == computed) {
      return null;
    }
    return String.format(
        Locale.ROOT,
        "CRC 0x%04x ≠ тооцсон 0x%04x%s",
        expected,
        computed,
        declared == actual ? "" : " (уртын талбар " + declared + " ≠ " + actual + ")");
  }

  @Override
  public @Nullable Object parseErrorAck(Channel channel, byte[] frame) {
    boolean extended = frame.length > 2 && frame[0] == 0x79;
    int lengthBytes = extended ? 2 : 1;
    if (frame.length < 2 + lengthBytes + 1 + SERIAL + CRC + TAIL
        || (frame[2 + lengthBytes] & 0xFF) == LOGIN) {
      return null; // нэвтрэлт задрахгүй бол сесс байхгүй — ACK-гүй хаана
    }
    // Traccar-ийн sendResponse-тэй ижил: толгой, урт 5, протокол, serial, CRC-ITU, 0D0A.
    int type = frame[2 + lengthBytes] & 0xFF;
    int serialAt = frame.length - TAIL - CRC - SERIAL;
    ByteBuf reply = Unpooled.buffer(2 + lengthBytes + 5 + TAIL);
    if (extended) {
      reply.writeShort(0x7979).writeShort(5);
    } else {
      reply.writeShort(0x7878).writeByte(5);
    }
    reply.writeByte(type).writeBytes(frame, serialAt, SERIAL);
    byte[] body = new byte[reply.writerIndex() - 2];
    reply.getBytes(2, body);
    reply.writeShort(crcItu(body, 0, body.length)).writeByte('\r').writeByte('\n');
    return reply;
  }

  /** Протокол 0x80 (серверийн команд); хариу нь 0x15/0x21 — Traccar {@code result}. */
  @Override
  public @Nullable Object encodeCommand(String text) {
    CommandEncoder encoder = new CommandEncoder(this);
    // Хэл (0x80-ийн сүүлийн 2 байт), нууц үгийн тохиргоо: Traccar-ийн анхдагч (shim AttributeUtil).
    encoder.setCacheManager(new CacheManager(new Config()));
    return encoder.encode(ProtocolSpec.customCommand(text));
  }

  @Override
  public boolean isKeepalive(byte[] frame) {
    return false; // heartbeat (0x13) нь төлөвийн өгөгдөлтэй — бичлэг болгоно
  }

  /** Traccar-ийн encoder-ийн кодлох хэсэг; загвар нь Traccar-ийн кэшээс биш — тодорхойгүй. */
  private static final class CommandEncoder extends Gt06ProtocolEncoder {
    CommandEncoder(Protocol protocol) {
      super(protocol);
    }

    @Override
    public @Nullable String getDeviceModel(long deviceId) {
      return null;
    }

    @Nullable Object encode(Command command) {
      return encodeCommand(command);
    }
  }

  private static int u16(byte[] b, int i) {
    return ((b[i] & 0xFF) << 8) | (b[i + 1] & 0xFF);
  }

  /** CRC-16/X-25 (CRC-ITU): poly 0x1021 reflected, init 0xFFFF, xorout 0xFFFF. */
  public static int crcItu(byte[] data, int offset, int length) {
    int crc = 0xFFFF;
    for (int i = offset; i < offset + length; i++) {
      crc ^= data[i] & 0xFF;
      for (int bit = 0; bit < 8; bit++) {
        crc = (crc & 1) != 0 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
      }
    }
    return crc ^ 0xFFFF;
  }
}
