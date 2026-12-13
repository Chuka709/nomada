package mn.nomada.sim.sink;

import io.netty.buffer.ByteBuf;
import io.netty.channel.ChannelHandlerContext;
import io.netty.handler.codec.ByteToMessageDecoder;
import java.nio.charset.StandardCharsets;
import java.util.List;
import mn.nomada.sim.proto.MalformedPacketException;
import org.jspecify.annotations.Nullable;

/**
 * Тэмдэгтээр төгсдөг текст мессежийн sink (H02 — {@code #}, GPS103 — {@code ;}). Мессеж бүрийг
 * {@link #handle}-д өгч, хариу байвал илгээнэ; буруу мессеж эсвэл хэт урт бол холболтыг хаана.
 */
abstract class TextSinkHandler extends ByteToMessageDecoder {
  protected final SinkStats stats;
  private final byte terminator;
  private final boolean keepTerminator;
  private final int maxMessage;

  /** readerIndex-ээс хойш төгсгөлгүй гэж аль хэдийн шалгасан байт. */
  private int scanned;

  TextSinkHandler(SinkStats stats, char terminator, boolean keepTerminator, int maxMessage) {
    this.stats = stats;
    this.terminator = (byte) terminator;
    this.keepTerminator = keepTerminator;
    this.maxMessage = maxMessage;
  }

  /** Нэг мессеж (тэргүүлэх хоосон зай, CR/LF-гүй); хариу эсвэл {@code null}. */
  protected abstract @Nullable String handle(String message);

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
      int end = in.indexOf(in.readerIndex() + scanned, in.writerIndex(), terminator);
      if (end < 0) {
        scanned = in.readableBytes();
        if (scanned > maxMessage) {
          reject(ctx, in);
        }
        return;
      }
      scanned = 0;
      int length = end - in.readerIndex() + (keepTerminator ? 1 : 0);
      if (length > maxMessage) {
        reject(ctx, in); // төгсгөлтэйгөө нэг read-д ирсэн ч хязгаар хүчинтэй
        return;
      }
      String message = in.readCharSequence(length, StandardCharsets.US_ASCII).toString().strip();
      if (!keepTerminator) {
        in.skipBytes(1);
      }
      if (message.isEmpty()) {
        continue;
      }
      String reply;
      try {
        reply = handle(message);
      } catch (MalformedPacketException e) {
        reject(ctx, in);
        return;
      }
      if (reply != null) {
        ctx.writeAndFlush(
            ctx.alloc().buffer().writeBytes(reply.getBytes(StandardCharsets.US_ASCII)));
      }
    }
  }

  private void reject(ChannelHandlerContext ctx, ByteBuf in) {
    stats.malformed.increment();
    in.skipBytes(in.readableBytes());
    scanned = 0;
    ctx.close();
  }

  @Override
  public void exceptionCaught(ChannelHandlerContext ctx, Throwable cause) {
    ctx.close();
  }
}
