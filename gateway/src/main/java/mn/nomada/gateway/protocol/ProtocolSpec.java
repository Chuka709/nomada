package mn.nomada.gateway.protocol;

import io.netty.channel.ChannelHandler;
import org.jspecify.annotations.Nullable;
import org.traccar.BaseProtocolDecoder;
import org.traccar.Protocol;

/** Нэг протоколын gateway талын тохиргоо: Traccar-ийн decoder + манай шалгалтууд. */
public interface ProtocolSpec extends Protocol {

  /** RawPacket.protocol-д бичигдэх нэр, жижиг үсгээр (docs/03). */
  @Override
  String getName();

  int defaultPort();

  /** Холболт бүрд шинэ frame decoder. */
  ChannelHandler newFrameDecoder();

  /** Холболт бүрд шинэ Traccar decoder (config, manager-уудыг дуудагч тавина). */
  BaseProtocolDecoder newProtocolDecoder();

  /**
   * Traccar шалгадаггүй бүрэн бүтэн байдлыг (CRC) шалгана.
   *
   * @return алдааны тайлбар, эсвэл зөв бол {@code null}
   */
  @Nullable String checkIntegrity(byte[] frame);

  /** Өгөгдөлгүй амьд байх дохио (raw.packets-д бичихгүй). */
  boolean isKeepalive(byte[] frame);
}
