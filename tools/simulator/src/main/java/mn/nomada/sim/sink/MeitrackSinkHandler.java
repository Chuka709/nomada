package mn.nomada.sim.sink;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.ByteBufUtil;
import io.netty.buffer.Unpooled;
import io.netty.channel.ChannelHandlerContext;
import io.netty.handler.codec.ByteToMessageDecoder;
import java.nio.charset.StandardCharsets;
import java.util.List;
import mn.nomada.sim.meitrack.MeitrackCodec;
import mn.nomada.sim.proto.MalformedPacketException;
import org.jspecify.annotations.Nullable;

/**
 * Meitrack сервер тал (Traccar-ийн зан төлөв): checksum, бүтцийг шалгаад {@code AAA}-г тоолно
 * (хариугүй), {@code CCC}-д бичлэгийн тоогоор хариулна. Нэг холболтод өөр IMEI, буруу checksum,
 * дэмжээгүй команд → холболтыг хаана.
 */
final class MeitrackSinkHandler extends ByteToMessageDecoder {
  private final SinkStats stats;
  private @Nullable String imei;

  MeitrackSinkHandler(SinkStats stats) {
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
    while (true) {
      MeitrackCodec.Frame f;
      int records;
      try {
        int total = MeitrackCodec.frameLength(in);
        if (total < 0) {
          return;
        }
        f = MeitrackCodec.read(ByteBufUtil.getBytes(in.readSlice(total)));
        if (!f.prefix().equals("$$")) {
          throw new MalformedPacketException("Meitrack: төхөөрөмжийн $$ биш");
        }
        records =
            switch (f.command()) {
              case "AAA" -> {
                MeitrackCodec.checkAaa(f);
                yield 1;
              }
              case "CCC" -> MeitrackCodec.cccRecords(f);
              default -> throw new MalformedPacketException("Meitrack: дэмжээгүй " + f.command());
            };
        if (imei != null && !imei.equals(f.imei())) {
          throw new MalformedPacketException("Meitrack: нэг холболтод өөр IMEI");
        }
      } catch (MalformedPacketException e) {
        reject(ctx, in);
        return;
      }
      if (imei == null) {
        imei = f.imei();
        stats.logins.increment(); // анхны пакет = төхөөрөмж танигдсан
      }
      stats.packets.increment();
      stats.records.add(records);
      if (f.command().equals("CCC")) {
        ctx.writeAndFlush(
            Unpooled.copiedBuffer(
                MeitrackCodec.cccAck(f.flag(), f.imei(), records), StandardCharsets.US_ASCII));
      }
    }
  }

  private void reject(ChannelHandlerContext ctx, ByteBuf in) {
    stats.malformed.increment();
    in.skipBytes(in.readableBytes());
    ctx.close();
  }

  @Override
  public void exceptionCaught(ChannelHandlerContext ctx, Throwable cause) {
    ctx.close();
  }
}
