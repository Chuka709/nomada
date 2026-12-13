package mn.nomada.sim.sink;

import io.netty.buffer.ByteBuf;
import io.netty.channel.ChannelHandlerContext;
import io.netty.handler.codec.ByteToMessageDecoder;
import java.util.List;
import mn.nomada.sim.proto.MalformedPacketException;
import mn.nomada.sim.ruptela.RuptelaCodec;

/**
 * Ruptela сервер тал: бичлэгийн фрейм (команд 1, 68) бүрийг CRC, бүтцээр шалгаад {@code 64 01}
 * илгээнэ. Нэг холболтод IMEI өөрчлөгдвөл, CRC/бүтэц буруу, эсвэл дэмжээгүй команд ирвэл холболтыг
 * хаана.
 */
final class RuptelaSinkHandler extends ByteToMessageDecoder {
  private final SinkStats stats;
  private long imei = -1;

  RuptelaSinkHandler(SinkStats stats) {
    this.stats = stats;
  }

  @Override
  public void channelActive(ChannelHandlerContext ctx) throws Exception {
    stats.active.increment();
    stats.accepted.increment();
    super.channelActive(ctx);
  }

  @Override
  public void channelInactive(ChannelHandlerContext ctx) throws Exception {
    stats.active.decrement();
    super.channelInactive(ctx);
  }

  @Override
  protected void decode(ChannelHandlerContext ctx, ByteBuf in, List<Object> out) {
    int total;
    while ((total = RuptelaCodec.frameLength(in)) > 0) {
      RuptelaCodec.Packet p;
      try {
        p = RuptelaCodec.readPacket(in.readSlice(total));
        if (p.command() != RuptelaCodec.RECORDS && p.command() != RuptelaCodec.EXTENDED_RECORDS) {
          throw new MalformedPacketException("Ruptela: дэмжээгүй команд " + p.command());
        }
        if (imei >= 0 && imei != p.imei()) {
          throw new MalformedPacketException("Ruptela: нэг холболтод өөр IMEI");
        }
      } catch (MalformedPacketException e) {
        stats.malformed.increment();
        in.skipBytes(in.readableBytes());
        ctx.close();
        return;
      }
      if (imei < 0) {
        imei = p.imei();
        stats.logins.increment(); // анхны пакет = төхөөрөмж танигдсан
      }
      stats.packets.increment();
      stats.records.add(p.records().size());
      ByteBuf ack = ctx.alloc().buffer(6);
      RuptelaCodec.writeAck(ack, true);
      ctx.writeAndFlush(ack);
    }
  }

  @Override
  public void exceptionCaught(ChannelHandlerContext ctx, Throwable cause) {
    ctx.close();
  }
}
