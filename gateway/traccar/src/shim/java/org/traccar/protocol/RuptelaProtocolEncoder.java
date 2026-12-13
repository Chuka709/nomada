package org.traccar.protocol;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.Unpooled;
import org.traccar.helper.Checksum;

/**
 * Nomada shim: decoder зөвхөн хариу үүсгэх {@code encodeContent}-ийг ашигладаг. Gateway команд
 * илгээдэггүй (M08-ийн GPRS команд — дараагийн шат) тул {@code BaseProtocolEncoder}-ийн хамаарлыг
 * авчрахгүй. Логик нь Traccar-ийн {@code RuptelaProtocolEncoder.encodeContent}-тэй ижил (Apache 2.0).
 */
public final class RuptelaProtocolEncoder {

  private RuptelaProtocolEncoder() {}

  public static ByteBuf encodeContent(int type, ByteBuf content) {
    ByteBuf buf = Unpooled.buffer();
    buf.writeShort(1 + content.readableBytes());
    buf.writeByte(100 + type);
    buf.writeBytes(content);
    buf.writeShort(
        Checksum.crc16(Checksum.CRC16_KERMIT, buf.nioBuffer(2, buf.writerIndex() - 2)));
    return buf;
  }
}
