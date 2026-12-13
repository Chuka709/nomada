package mn.nomada.sim.sink;

import io.netty.buffer.ByteBuf;
import io.netty.channel.ChannelHandlerContext;
import io.netty.handler.codec.ByteToMessageDecoder;
import java.util.List;
import mn.nomada.sim.gt06.Gt06Codec;
import mn.nomada.sim.proto.MalformedPacketException;

/**
 * GT06 сервер тал: нэвтрэлт (0x01) ба heartbeat (0x13)-д ижил протокол, serial-аар хариулна;
 * байршил (0x12)-ийг тоолно (GT06 байршлыг баталгаажуулдаггүй). Нэвтрэлтээс өмнөх өгөгдөл, буруу
 * пакет (эхлэл, урт, CRC, 0D0A) ирвэл холболтыг хаана.
 */
final class Gt06SinkHandler extends ByteToMessageDecoder {
  private final SinkStats stats;
  private boolean loggedIn;

  Gt06SinkHandler(SinkStats stats) {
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
    while (in.readableBytes() >= Gt06Codec.FRAME_OVERHEAD) {
      if (in.getUnsignedShort(in.readerIndex()) != 0x7878) {
        reject(ctx, in);
        return;
      }
      int total = in.getUnsignedByte(in.readerIndex() + 2) + Gt06Codec.FRAME_OVERHEAD;
      if (in.readableBytes() < total) {
        return;
      }
      Gt06Codec.Frame frame;
      try {
        frame = Gt06Codec.readFrame(in.readSlice(total));
        if (frame.protocol() == Gt06Codec.LOGIN) {
          Gt06Codec.readLoginImei(frame);
          loggedIn = true;
          stats.logins.increment();
          reply(ctx, Gt06Codec.LOGIN, frame.serial());
        } else if (!loggedIn) {
          throw new MalformedPacketException("GT06: нэвтрэлтээс өмнө өгөгдөл");
        } else if (frame.protocol() == Gt06Codec.LOCATION) {
          Gt06Codec.readLocation(frame);
          stats.packets.increment();
          stats.records.increment();
        } else if (frame.protocol() == Gt06Codec.HEARTBEAT) {
          reply(ctx, Gt06Codec.HEARTBEAT, frame.serial());
        }
      } catch (MalformedPacketException e) {
        reject(ctx, in);
        return;
      }
    }
  }

  private static void reply(ChannelHandlerContext ctx, int protocol, int serial) {
    ByteBuf buf = ctx.alloc().buffer(10);
    Gt06Codec.writeFrame(buf, protocol, serial, b -> {});
    ctx.writeAndFlush(buf);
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
