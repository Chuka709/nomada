package mn.nomada.sim.wialon;

import io.netty.buffer.ByteBuf;
import java.nio.charset.StandardCharsets;
import java.util.List;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.Protocol;

/** Wialon IPS 2.0: нэг бичлэг → {@code #D#}, олон (хар хайрцаг) → {@code #B#}. */
public final class WialonProtocol implements Protocol {
  /** Хариуны мөрийн дээд урт. */
  static final int MAX_RESPONSE = 64;

  @Override
  public String name() {
    return "wialon";
  }

  @Override
  public int defaultPort() {
    return 5039;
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

  private static final class Session implements ClientSession {
    private final String imei;

    Session(String imei) {
      this.imei = imei;
    }

    @Override
    public void writeLogin(ByteBuf out) {
      out.writeCharSequence(WialonCodec.login(imei, "NA"), StandardCharsets.US_ASCII);
    }

    @Override
    public void writeData(ByteBuf out, List<Fix> fixes) {
      String msg = fixes.size() == 1 ? WialonCodec.data(fixes.get(0)) : WialonCodec.blackBox(fixes);
      out.writeCharSequence(msg, StandardCharsets.UTF_8);
    }

    @Override
    public void decode(ByteBuf in, Events events) {
      while (true) {
        int eol = in.indexOf(in.readerIndex(), in.writerIndex(), (byte) '\n');
        if (eol < 0) {
          if (in.readableBytes() > MAX_RESPONSE) {
            in.skipBytes(in.readableBytes());
            events.protocolError();
          }
          return;
        }
        String line =
            in.readCharSequence(eol - in.readerIndex(), StandardCharsets.US_ASCII)
                .toString()
                .strip();
        in.skipBytes(1);
        handle(line, events);
      }
    }

    private static void handle(String line, Events events) {
      if (line.startsWith("#AL#")) {
        if (line.equals("#AL#1")) {
          events.loginAccepted();
        } else {
          events.loginRejected();
        }
      } else if (line.equals("#AD#1")) {
        events.acknowledged(1);
      } else if (line.startsWith("#AB#")) {
        try {
          events.acknowledged(Integer.parseInt(line.substring(4)));
        } catch (NumberFormatException e) {
          events.protocolError();
        }
      } else if (!line.isEmpty() && !line.equals("#AP#")) {
        events.protocolError(); // #AD#-1, #AD#0, #AD#10 … — сервер бичлэгийг хүлээж аваагүй
      }
    }
  }
}
