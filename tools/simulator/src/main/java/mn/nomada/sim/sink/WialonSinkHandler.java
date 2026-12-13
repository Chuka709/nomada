package mn.nomada.sim.sink;

import io.netty.buffer.ByteBuf;
import io.netty.channel.ChannelHandlerContext;
import io.netty.handler.codec.ByteToMessageDecoder;
import java.nio.charset.StandardCharsets;
import java.util.List;
import mn.nomada.sim.proto.MalformedPacketException;
import mn.nomada.sim.wialon.WialonCodec;

/**
 * Wialon IPS 2.0 сервер тал: {@code #L#} → {@code #AL#1}, {@code #D#} → {@code #AD#1}, {@code #B#}
 * → {@code #AB#тоо}, {@code #P#} → {@code #AP#}. Буруу мессеж (CRC, талбарын тоо, нэвтрэлтээс өмнө
 * өгөгдөл) ирвэл холболтыг хаана.
 */
final class WialonSinkHandler extends ByteToMessageDecoder {
  /** Хар хайрцгийн {@code #B#} мөр олон бичлэгтэй тул Teltonika-тай ижил дээд хязгаар. */
  static final int MAX_LINE = 64 * 1024;

  private final SinkStats stats;
  private boolean loggedIn;

  /** readerIndex-ээс хойш {@code \n}-гүй гэж аль хэдийн шалгасан байт. */
  private int scanned;

  WialonSinkHandler(SinkStats stats) {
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
      // Өмнө нь шалгасан хэсгийг дахин хайхгүй — удаан илгээгч мөр бүрд 64 KiB дахин скан
      // хийлгэхгүй.
      int eol = in.indexOf(in.readerIndex() + scanned, in.writerIndex(), (byte) '\n');
      if (eol < 0) {
        scanned = in.readableBytes();
        if (scanned > MAX_LINE) {
          reject(ctx, in);
        }
        return;
      }
      scanned = 0;
      String line = in.readCharSequence(eol - in.readerIndex(), StandardCharsets.UTF_8).toString();
      in.skipBytes(1);
      line = line.endsWith("\r") ? line.substring(0, line.length() - 1) : line;
      if (line.isEmpty()) {
        continue;
      }
      String reply;
      try {
        reply = handle(line);
      } catch (MalformedPacketException e) {
        reject(ctx, in);
        return;
      }
      ctx.writeAndFlush(ctx.alloc().buffer().writeBytes(reply.getBytes(StandardCharsets.US_ASCII)));
    }
  }

  private String handle(String line) {
    if (line.equals("#P#")) {
      return "#AP#\r\n";
    }
    WialonCodec.Message m = WialonCodec.parse(line);
    if (m.type().equals("L")) {
      loggedIn = true;
      stats.logins.increment();
      return "#AL#1\r\n";
    }
    if (!loggedIn) {
      throw new MalformedPacketException("Wialon: нэвтрэлтээс өмнө өгөгдөл");
    }
    stats.packets.increment();
    stats.records.add(m.records().size());
    return switch (m.type()) {
      case "B" -> "#AB#" + m.records().size() + "\r\n";
      case "SD" -> "#ASD#1\r\n";
      default -> "#AD#1\r\n";
    };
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
