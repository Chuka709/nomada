package mn.nomada.sim.gps103;

import io.netty.buffer.ByteBuf;
import java.nio.charset.StandardCharsets;
import java.util.List;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.Protocol;

/**
 * GPS103 (TK103B): нэвтрэлт → {@code LOAD} (төгсгөлийн тэмдэггүй). Байршлыг сервер
 * баталгаажуулдаггүй — TCP-д бичигдмэгц хүргэгдсэнд тооцно. Серверийн бусад мөрийг (команд, {@code
 * ON}) үл тооно.
 */
public final class Gps103Protocol implements Protocol {
  @Override
  public String name() {
    return "gps103";
  }

  @Override
  public int defaultPort() {
    return 5001;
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
    return new ClientSession() {
      private boolean loggedIn;

      @Override
      public void writeLogin(ByteBuf out) {
        out.writeCharSequence(Gps103Codec.login(imei), StandardCharsets.US_ASCII);
      }

      @Override
      public void writeData(ByteBuf out, List<Fix> fixes) {
        for (Fix f : fixes) {
          out.writeCharSequence(
              Gps103Codec.Location.of(f, imei).format() + ";", StandardCharsets.US_ASCII);
        }
      }

      @Override
      public void decode(ByteBuf in, Events events) {
        if (loggedIn) {
          in.skipBytes(in.readableBytes());
          return;
        }
        // «LOAD» нь хэд хэдэн TCP хэсэгт хуваагдаж ирж болно.
        int n = Math.min(in.readableBytes(), Gps103Codec.LOAD.length());
        String head = in.toString(in.readerIndex(), n, StandardCharsets.US_ASCII);
        if (!Gps103Codec.LOAD.startsWith(head)) {
          in.skipBytes(in.readableBytes());
          events.protocolError();
        } else if (n == Gps103Codec.LOAD.length()) {
          in.skipBytes(n);
          loggedIn = true;
          events.loginAccepted();
          in.skipBytes(in.readableBytes());
        }
      }

      @Override
      public void corrupt(ByteBuf packet) {
        Protocol.corruptFirstDigitAfterMiddle(packet);
      }
    };
  }
}
