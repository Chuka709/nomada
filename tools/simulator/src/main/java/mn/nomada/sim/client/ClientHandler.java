package mn.nomada.sim.client;

import io.netty.buffer.ByteBuf;
import io.netty.channel.ChannelHandlerContext;
import io.netty.handler.codec.ByteToMessageDecoder;
import java.util.List;
import mn.nomada.sim.proto.Protocol;

/** Нэг холболт: серверийн хариуг протоколын {@link Protocol.ClientSession}-д дамжуулна. */
final class ClientHandler extends ByteToMessageDecoder {
  private final Device device;
  private final Protocol.ClientSession session;

  ClientHandler(Device device, Protocol.ClientSession session) {
    this.device = device;
    this.session = session;
  }

  @Override
  public void channelActive(ChannelHandlerContext ctx) throws Exception {
    device.onConnected(ctx.channel(), session);
    super.channelActive(ctx);
  }

  @Override
  protected void decode(ChannelHandlerContext ctx, ByteBuf in, List<Object> out) {
    if (!ctx.channel().isActive()) {
      in.skipBytes(in.readableBytes());
      return;
    }
    session.decode(in, device.events(ctx.channel()));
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
