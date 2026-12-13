package mn.nomada.sim.h02;

import io.netty.buffer.ByteBuf;
import java.nio.charset.StandardCharsets;
import java.util.List;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.Protocol;

/**
 * H02: нэвтрэлтгүй (ID мессеж бүрд), checksum-гүй, сервер байршлыг баталгаажуулдаггүй — GT06-ийн
 * адил TCP-д бичигдмэгц хүргэгдсэнд тооцно. Серверээс ирэх мөрийг (команд, V4 хариу) үл тооно.
 */
public final class H02Protocol implements Protocol {
  @Override
  public String name() {
    return "h02";
  }

  @Override
  public int defaultPort() {
    return 5013;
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
  public boolean hasLogin() {
    return false;
  }

  @Override
  public ClientSession newClientSession(String imei) {
    return new ClientSession() {
      @Override
      public void writeLogin(ByteBuf out) {
        // нэвтрэлт байхгүй
      }

      @Override
      public void writeData(ByteBuf out, List<Fix> fixes) {
        for (Fix f : fixes) {
          out.writeCharSequence(H02Codec.Location.of(f, imei).format(), StandardCharsets.US_ASCII);
        }
      }

      @Override
      public void decode(ByteBuf in, Events events) {
        in.skipBytes(in.readableBytes());
      }

      @Override
      public void corrupt(ByteBuf packet) {
        Protocol.corruptFirstDigitAfterMiddle(packet);
      }
    };
  }
}
