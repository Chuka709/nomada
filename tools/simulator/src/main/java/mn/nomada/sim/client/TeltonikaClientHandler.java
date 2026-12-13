package mn.nomada.sim.client;

import io.netty.buffer.ByteBuf;
import io.netty.channel.ChannelHandlerContext;
import io.netty.handler.codec.ByteToMessageDecoder;
import java.util.List;
import mn.nomada.sim.teltonika.TeltonikaCodec;

/** Серверийн хариу: эхлээд 1 байт (нэвтрэлт), дараа нь пакет бүрд 4 байт ACK (бичлэгийн тоо). */
final class TeltonikaClientHandler extends ByteToMessageDecoder {
  private final Device device;
  private boolean loggedIn;

  TeltonikaClientHandler(Device device) {
    this.device = device;
  }

  @Override
  public void channelActive(ChannelHandlerContext ctx) throws Exception {
    device.onConnected(ctx.channel());
    super.channelActive(ctx);
  }

  @Override
  protected void decode(ChannelHandlerContext ctx, ByteBuf in, List<Object> out) {
    if (!loggedIn) {
      if (!in.isReadable()) {
        return;
      }
      if (in.readUnsignedByte() != TeltonikaCodec.LOGIN_ACCEPTED) {
        in.skipBytes(in.readableBytes());
        device.onLoginRejected();
        ctx.close();
        return;
      }
      loggedIn = true;
      device.onLoginAccepted();
    }
    while (in.readableBytes() >= 4 && ctx.channel().isActive()) {
      device.onAck(in.readInt());
    }
  }

  @Override
  public void channelInactive(ChannelHandlerContext ctx) throws Exception {
    device.onDisconnected(ctx.channel());
    super.channelInactive(ctx);
  }

  @Override
  public void exceptionCaught(ChannelHandlerContext ctx, Throwable cause) {
    ctx.close();
  }
}
