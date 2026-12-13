package mn.nomada.sim.sink;

import io.netty.buffer.ByteBuf;
import io.netty.channel.ChannelHandlerContext;
import io.netty.handler.codec.ByteToMessageDecoder;
import java.nio.charset.StandardCharsets;
import java.util.List;
import mn.nomada.sim.teltonika.MalformedPacketException;
import mn.nomada.sim.teltonika.TeltonikaCodec;

/**
 * Teltonika серверийн хамгийн энгийн тал: IMEI нэвтрэлтэд {@code 0x01}, зөв пакет бүрд бичлэгийн
 * тоог буцаана. Буруу пакет (preamble, урт, CRC, бүтэц) ирвэл ACK-гүйгээр холболтыг хаана —
 * төхөөрөмж дахин холбогдоод илгээнэ.
 */
final class TeltonikaSinkHandler extends ByteToMessageDecoder {
  /** Teltonika-гийн бодит пакет ~1–2 KB; үүнээс том урт бол буруу/халдлага гэж үзнэ. */
  static final int MAX_DATA_LENGTH = 64 * 1024;

  private final SinkStats stats;
  private boolean loggedIn;

  TeltonikaSinkHandler(SinkStats stats) {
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
    if (!loggedIn) {
      if (in.readableBytes() < 2) {
        return;
      }
      int length = in.getUnsignedShort(in.readerIndex());
      if (length < 1 || length > 32) {
        reject(ctx, in);
        return;
      }
      if (in.readableBytes() < 2 + length) {
        return;
      }
      in.skipBytes(2);
      CharSequence imei = in.readCharSequence(length, StandardCharsets.US_ASCII);
      if (!imei.chars().allMatch(Character::isDigit)) {
        reject(ctx, in);
        return;
      }
      loggedIn = true;
      stats.logins.increment();
      ctx.writeAndFlush(ctx.alloc().buffer(1).writeByte(TeltonikaCodec.LOGIN_ACCEPTED));
    }
    while (in.readableBytes() >= 8) {
      int start = in.readerIndex();
      long dataLength = in.getUnsignedInt(start + 4);
      if (in.getInt(start) != 0 || dataLength < 3 || dataLength > MAX_DATA_LENGTH) {
        reject(ctx, in);
        return;
      }
      int frameLength = (int) dataLength + TeltonikaCodec.FRAME_OVERHEAD;
      if (in.readableBytes() < frameLength) {
        return;
      }
      ByteBuf frame = in.readSlice(frameLength);
      int records;
      try {
        records = TeltonikaCodec.readAvl(frame).records().size();
      } catch (MalformedPacketException e) {
        reject(ctx, in);
        return;
      }
      stats.packets.increment();
      stats.records.add(records);
      ctx.writeAndFlush(ctx.alloc().buffer(4).writeInt(records));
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
