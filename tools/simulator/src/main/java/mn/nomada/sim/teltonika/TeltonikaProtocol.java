package mn.nomada.sim.teltonika;

import io.netty.buffer.ByteBuf;
import java.util.ArrayList;
import java.util.List;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.Protocol;
import mn.nomada.sim.teltonika.AvlRecord.IoValue;

/** Teltonika TCP: IMEI → {@code 0x01}; AVL пакет → бичлэгийн тоо (4 байт). */
public final class TeltonikaProtocol implements Protocol {
  private final int codec;

  public TeltonikaProtocol(int codec) {
    if (codec != TeltonikaCodec.CODEC_8 && codec != TeltonikaCodec.CODEC_8E) {
      throw new IllegalArgumentException("codec 8 | 8E");
    }
    this.codec = codec;
  }

  @Override
  public String name() {
    return codec == TeltonikaCodec.CODEC_8E ? "teltonika-8e" : "teltonika";
  }

  @Override
  public int defaultPort() {
    return 5027;
  }

  @Override
  public boolean serverAcknowledgesData() {
    return true;
  }

  @Override
  public int maxBatch() {
    return 255;
  }

  @Override
  public ClientSession newClientSession(String imei) {
    return new Session(imei);
  }

  /** Протоколоос үл хамаарах бичлэгийг FMB-ийн түгээмэл IO-той AVL бичлэг болгоно. */
  static AvlRecord toAvl(Fix f) {
    List<IoValue> io =
        List.of(
            new IoValue(1, 239, f.ignition() ? 1 : 0), // ignition
            new IoValue(1, 240, f.speedKmh() > 0 ? 1 : 0), // movement
            new IoValue(1, 21, f.gsmSignal()),
            new IoValue(2, 66, f.voltageMv()), // гадаад тэжээл, мВ
            new IoValue(4, 16, f.odometerMeters())); // нийт гүйлт, м
    return new AvlRecord(
        f.timeMs(),
        0,
        (int) Math.round(f.lon() * 1e7),
        (int) Math.round(f.lat() * 1e7),
        f.altitude(),
        f.heading(),
        f.satellites(),
        f.speedKmh(),
        0,
        io.size(),
        io,
        List.of());
  }

  private final class Session implements ClientSession {
    private final String imei;
    private boolean loggedIn;

    Session(String imei) {
      this.imei = imei;
    }

    @Override
    public void writeLogin(ByteBuf out) {
      TeltonikaCodec.writeLogin(out, imei);
    }

    @Override
    public void writeData(ByteBuf out, List<Fix> fixes) {
      List<AvlRecord> records = new ArrayList<>(fixes.size());
      for (Fix f : fixes) {
        records.add(toAvl(f));
      }
      TeltonikaCodec.writeAvl(out, codec, records);
    }

    @Override
    public void decode(ByteBuf in, Events events) {
      if (!loggedIn) {
        if (!in.isReadable()) {
          return;
        }
        if (in.readUnsignedByte() != TeltonikaCodec.LOGIN_ACCEPTED) {
          in.skipBytes(in.readableBytes());
          events.loginRejected();
          return;
        }
        loggedIn = true;
        events.loginAccepted();
      }
      while (in.readableBytes() >= 4) {
        events.acknowledged(in.readInt());
      }
    }
  }
}
