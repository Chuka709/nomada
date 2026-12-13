package mn.nomada.gateway.protocol;

import io.netty.buffer.ByteBuf;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandler;
import org.jspecify.annotations.Nullable;
import org.traccar.BaseProtocolDecoder;
import org.traccar.Protocol;

/** Нэг протоколын gateway талын тохиргоо: Traccar-ийн decoder + манай шалгалтууд. */
public interface ProtocolSpec extends Protocol {

  /** RawPacket.protocol-д бичигдэх нэр, жижиг үсгээр (docs/03). */
  @Override
  String getName();

  /** Анхдагч порт — docs/17-ийн хүснэгт (Traccar-ийн дугаарлалттай ижил). */
  int defaultPort();

  /** Холболт бүрд шинэ frame decoder (гаралт нь нэг фреймийн {@link ByteBuf}). */
  ChannelHandler newFrameDecoder();

  /**
   * Холболт бүрд шинэ outbound encoder ({@code null} бол хэрэггүй): decoder-ийн бичсэн хариуг
   * (жишээ нь {@code String}) байт болгоно.
   */
  default @Nullable ChannelHandler newEncoder() {
    return null;
  }

  /** Холболт бүрд шинэ Traccar decoder (config, manager-уудыг дуудагч тавина). */
  BaseProtocolDecoder newProtocolDecoder();

  /**
   * Traccar шалгадаггүй бүрэн бүтэн байдлыг (CRC) шалгана. Холболтын төлөвийг (протоколын хувилбар
   * г.м.) {@code channel}-ийн атрибутад хадгалж болно; decode-оос өмнө дуудагдана.
   *
   * @return алдааны тайлбар, эсвэл зөв бол {@code null}
   */
  @Nullable String checkIntegrity(Channel channel, byte[] frame);

  /**
   * Traccar decoder-т өгөх мессеж. Анхдагч нь фрейм өөрөө; өөр төрөл (текст г.м.) буцаавал {@code
   * frame}-ийг энд чөлөөлнө. Түүхий payload (raw.packets) нь үргэлж эх байт.
   */
  default Object decoderInput(Channel channel, ByteBuf frame) {
    return frame;
  }

  /** Өгөгдөлгүй амьд байх дохио (raw.packets-д бичихгүй). */
  boolean isKeepalive(byte[] frame);
}
