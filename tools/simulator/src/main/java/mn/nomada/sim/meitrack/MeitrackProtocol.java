package mn.nomada.sim.meitrack;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.ByteBufUtil;
import java.util.List;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.MalformedPacketException;
import mn.nomada.sim.proto.Protocol;

/**
 * Meitrack: нэвтрэлтгүй, пакет бүр IMEI-тэй, checksum-тай. Хоёр хувилбар:
 *
 * <ul>
 *   <li>{@code meitrack} — {@code AAA} текст, нэг пакетад нэг байршил; сервер хариулдаггүй (H02-ийн
 *       адил TCP-д бичигдмэгц хүргэгдсэнд тооцно).
 *   <li>{@code meitrack-ccc} — {@code CCC} хоёртын blackbox, нэг пакетад ≤ {@link #CCC_BATCH};
 *       сервер бичлэгийн тоогоор баталгаажуулна.
 * </ul>
 */
public final class MeitrackProtocol implements Protocol {
  /** 40 × 52 байт ≈ 2.1 КБ — Traccar-ийн 32 КБ-ын фреймд хол багтана. */
  static final int CCC_BATCH = 40;

  private final boolean ccc;

  public MeitrackProtocol(boolean ccc) {
    this.ccc = ccc;
  }

  @Override
  public String name() {
    return ccc ? "meitrack-ccc" : "meitrack";
  }

  @Override
  public int defaultPort() {
    return 5020;
  }

  @Override
  public boolean serverAcknowledgesData() {
    return ccc;
  }

  @Override
  public int maxBatch() {
    return ccc ? CCC_BATCH : 1;
  }

  @Override
  public boolean hasLogin() {
    return false;
  }

  @Override
  public ClientSession newClientSession(String imei) {
    return new ClientSession() {
      private int sequence;
      private int pending;

      @Override
      public void writeLogin(ByteBuf out) {
        // нэвтрэлт байхгүй
      }

      @Override
      public void writeData(ByteBuf out, List<Fix> fixes) {
        if (ccc) {
          out.writeBytes(MeitrackCodec.ccc(MeitrackCodec.flag(sequence++), imei, fixes));
          pending = fixes.size();
        } else {
          for (Fix f : fixes) {
            out.writeBytes(MeitrackCodec.aaa(MeitrackCodec.flag(sequence++), imei, f));
          }
        }
      }

      @Override
      public void decode(ByteBuf in, Events events) {
        if (!ccc) {
          in.skipBytes(in.readableBytes()); // AAA-д хариу байхгүй (серверийн команд — үл тооно)
          return;
        }
        // Серверийн хариуг мөрөөр таслана: Traccar-ийн CCC хариуны уртын талбар (27 + n/10) нь
        // n ≥ 20 үед бодит уртаас их — уртаар хүлээвэл ACK хэзээ ч бүрдэхгүй.
        try {
          int end;
          while ((end = in.indexOf(in.readerIndex(), in.writerIndex(), (byte) '\n')) >= 0) {
            MeitrackCodec.Frame f =
                MeitrackCodec.read(ByteBufUtil.getBytes(in.readSlice(end - in.readerIndex() + 1)));
            if (!f.command().equals("CCC")) {
              continue; // серверийн бусад команд — үл тооно
            }
            int count = MeitrackCodec.cccAckCount(f);
            if (count != pending) {
              events.protocolError();
              return;
            }
            pending = 0;
            events.acknowledged(count);
          }
          if (in.readableBytes() > MeitrackCodec.MAX_FRAME) {
            throw new MalformedPacketException("Meitrack: хариу хэт урт");
          }
        } catch (MalformedPacketException e) {
          in.skipBytes(in.readableBytes());
          events.protocolError();
        }
      }
    };
  }
}
