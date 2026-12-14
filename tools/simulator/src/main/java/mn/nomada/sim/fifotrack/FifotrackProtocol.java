package mn.nomada.sim.fifotrack;

import io.netty.buffer.ByteBuf;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.MalformedPacketException;
import mn.nomada.sim.proto.Protocol;
import org.jspecify.annotations.Nullable;

/**
 * Fifotrack: нэвтрэлтгүй, мессеж бүр IMEI ба index-тэй, XOR checksum-тай. Хоёр хувилбар:
 *
 * <ul>
 *   <li>{@code fifotrack} — {@code A01} (тээврийн трекер); сервер хариулдаггүй — TCP-д бичигдмэгц
 *       хүргэгдсэнд тооцно.
 *   <li>{@code fifotrack-a03} — {@code A03}; сервер мессеж бүрийг index-ээр баталгаажуулна.
 * </ul>
 */
public final class FifotrackProtocol implements Protocol {
  private final boolean a03;

  public FifotrackProtocol(boolean a03) {
    this.a03 = a03;
  }

  @Override
  public String name() {
    return a03 ? "fifotrack-a03" : "fifotrack";
  }

  @Override
  public int defaultPort() {
    return 5124;
  }

  @Override
  public boolean serverAcknowledgesData() {
    return a03;
  }

  @Override
  public int maxBatch() {
    return 1;
  }

  @Override
  public boolean hasLogin() {
    return false;
  }

  @Override
  public ClientSession newClientSession(String imei) {
    return new ClientSession() {
      private int index;
      private @Nullable String pending;

      @Override
      public void writeLogin(ByteBuf out) {
        // нэвтрэлт байхгүй
      }

      @Override
      public void writeData(ByteBuf out, List<Fix> fixes) {
        for (Fix f : fixes) {
          index = (index + 1) & 0xFFFF;
          String message =
              a03 ? FifotrackCodec.a03(imei, index, f) : FifotrackCodec.a01(imei, index, f);
          out.writeCharSequence(message, StandardCharsets.US_ASCII);
          pending = Integer.toHexString(index).toUpperCase(Locale.ROOT);
        }
      }

      @Override
      public void decode(ByteBuf in, Events events) {
        if (!a03) {
          in.skipBytes(in.readableBytes()); // A01-д хариу байхгүй
          return;
        }
        int end;
        while ((end = in.indexOf(in.readerIndex(), in.writerIndex(), (byte) '\n')) >= 0) {
          String line =
              in.readCharSequence(end - in.readerIndex() + 1, StandardCharsets.US_ASCII)
                  .toString()
                  .strip();
          if (line.isEmpty()) {
            continue;
          }
          FifotrackCodec.Message m;
          try {
            m = FifotrackCodec.readResponse(line);
          } catch (MalformedPacketException e) {
            in.skipBytes(in.readableBytes());
            events.protocolError();
            return;
          }
          if (!m.command().equals("A03")) {
            continue; // серверийн бусад команд — үл тооно
          }
          if (!m.index().equals(pending)) {
            events.protocolError();
            return;
          }
          pending = null;
          events.acknowledged(1);
        }
        if (in.readableBytes() > FifotrackCodec.MAX_MESSAGE) {
          in.skipBytes(in.readableBytes());
          events.protocolError();
        }
      }
    };
  }
}
