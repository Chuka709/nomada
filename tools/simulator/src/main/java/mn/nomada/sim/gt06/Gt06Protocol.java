package mn.nomada.sim.gt06;

import io.netty.buffer.ByteBuf;
import java.util.List;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.MalformedPacketException;
import mn.nomada.sim.proto.Protocol;

/**
 * GT06: нэвтрэлт (0x01) → сервер ижил протоколоор хариулна; байршил (0x12)-ийг сервер
 * баталгаажуулдаггүй тул нэг пакет нэг бичлэг, TCP-д бичигдмэгц хүргэгдсэнд тооцно.
 */
public final class Gt06Protocol implements Protocol {
  @Override
  public String name() {
    return "gt06";
  }

  @Override
  public int defaultPort() {
    return 5023;
  }

  @Override
  public boolean serverAcknowledgesData() {
    return false;
  }

  @Override
  public int maxBatch() {
    return 1;
  }

  @Override
  public ClientSession newClientSession(String imei) {
    return new Session(imei);
  }

  private static final class Session implements ClientSession {
    private final String imei;
    private final int mnc;
    private final int lac;
    private final int cellId;
    private int serial;
    private boolean loggedIn;

    Session(String imei) {
      this.imei = imei;
      int h = imei.hashCode();
      this.mnc = (h & 1) == 0 ? 99 : 88; // Mobicom / Unitel
      this.lac = 1 + Math.floorMod(h >> 1, 0xFFFE);
      this.cellId = 1 + Math.floorMod(h >> 3, 0xFFFFFE);
    }

    private int nextSerial() {
      serial = (serial + 1) & 0xFFFF;
      return serial;
    }

    @Override
    public void writeLogin(ByteBuf out) {
      Gt06Codec.writeLogin(out, imei, nextSerial());
    }

    @Override
    public void writeData(ByteBuf out, List<Fix> fixes) {
      for (Fix f : fixes) {
        Gt06Codec.writeLocation(out, Gt06Location.of(f, mnc, lac, cellId, nextSerial()));
      }
    }

    @Override
    public void decode(ByteBuf in, Events events) {
      while (in.readableBytes() >= Gt06Codec.FRAME_OVERHEAD) {
        int length = in.getUnsignedByte(in.readerIndex() + 2);
        int total = length + Gt06Codec.FRAME_OVERHEAD;
        if (in.readableBytes() < total) {
          return;
        }
        Gt06Codec.Frame frame;
        try {
          frame = Gt06Codec.readFrame(in.readSlice(total));
        } catch (MalformedPacketException e) {
          in.skipBytes(in.readableBytes());
          events.protocolError();
          return;
        }
        if (frame.protocol() == Gt06Codec.LOGIN && !loggedIn) {
          loggedIn = true;
          events.loginAccepted();
        }
      }
    }
  }
}
