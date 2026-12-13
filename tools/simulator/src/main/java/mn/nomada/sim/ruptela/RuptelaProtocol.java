package mn.nomada.sim.ruptela;

import io.netty.buffer.ByteBuf;
import java.util.List;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.MalformedPacketException;
import mn.nomada.sim.proto.Protocol;

/**
 * Ruptela: нэвтрэлтгүй, пакет бүр IMEI-тэй; сервер бичлэгийн пакет бүрийг {@code 64 01}-ээр
 * баталгаажуулна (тоогүй — нэг пакет замд байх тул сүүлд илгээсэн пакетын бичлэгийг тооцно).
 */
public final class RuptelaProtocol implements Protocol {
  /**
   * Бичлэг 39 байт (IO-той), толгой 11 + урт/CRC 4: 25 бичлэг = 990 байт нь Traccar-ийн фреймийн
   * дээд хэмжээ {@link RuptelaCodec#MAX_FRAME} (1024)-д багтана.
   */
  static final int MAX_BATCH = 25;

  @Override
  public String name() {
    return "ruptela";
  }

  @Override
  public int defaultPort() {
    return 5046;
  }

  @Override
  public boolean serverAcknowledgesData() {
    return true;
  }

  @Override
  public int maxBatch() {
    return MAX_BATCH;
  }

  @Override
  public boolean hasLogin() {
    return false;
  }

  @Override
  public ClientSession newClientSession(String imei) {
    return new ClientSession() {
      // Сүүлд илгээсэн (баталгаа хүлээж буй) пакетын бичлэг.
      private int pending;

      @Override
      public void writeLogin(ByteBuf out) {
        // нэвтрэлт байхгүй
      }

      @Override
      public void writeData(ByteBuf out, List<Fix> fixes) {
        RuptelaCodec.writeRecords(out, imei, fixes);
        pending = fixes.size();
      }

      @Override
      public void decode(ByteBuf in, Events events) {
        int total;
        while ((total = RuptelaCodec.frameLength(in)) > 0) {
          ByteBuf p;
          try {
            p = RuptelaCodec.payload(in.readSlice(total));
          } catch (MalformedPacketException e) {
            in.skipBytes(in.readableBytes());
            events.protocolError();
            return;
          }
          if (p.readableBytes() == 2 && p.getUnsignedByte(0) == RuptelaCodec.ACK) {
            if (p.getUnsignedByte(1) == 1) {
              int n = pending;
              pending = 0;
              events.acknowledged(n);
            } else {
              events.acknowledged(0); // сервер татгалзсан
            }
          }
          // бусад команд (серверээс тохиргоо, файл) — үл тооно
        }
      }
    };
  }
}
