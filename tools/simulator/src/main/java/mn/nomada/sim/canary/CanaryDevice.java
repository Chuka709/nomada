package mn.nomada.sim.canary;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.Unpooled;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.time.Duration;
import java.util.List;
import java.util.function.BooleanSupplier;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.Protocol;
import org.jspecify.annotations.Nullable;

/**
 * Канар төхөөрөмжийн нэг TCP холболт (blocking — 30 сек тутам нэг бичлэг; Netty шаардлагагүй).
 * Холболт тасарвал дараагийн {@link #send}-д дахин холбогдоно.
 */
public final class CanaryDevice implements AutoCloseable {
  /** Gateway хугацаандаа ACK буцаасангүй (бичлэг Kafka-д бичигдээгүй байж болно). */
  public static final class AckTimeoutException extends IOException {
    private static final long serialVersionUID = 1L;

    AckTimeoutException(String what) {
      super(what + " хугацаандаа ирсэнгүй");
    }
  }

  private final InetSocketAddress address;
  private final Protocol protocol;
  private final String imei;
  private final int timeoutMs;
  private final byte[] chunk = new byte[4096];
  private @Nullable Socket socket;
  private Protocol.@Nullable ClientSession session;
  private @Nullable ByteBuf in;

  public CanaryDevice(String host, int port, Protocol protocol, String imei, Duration timeout) {
    if (!protocol.serverAcknowledgesData()) {
      throw new IllegalArgumentException(
          protocol.name() + " өгөгдлийг баталгаажуулдаггүй — канарт ACK-тай протокол хэрэгтэй");
    }
    this.address = InetSocketAddress.createUnresolved(host, port);
    this.protocol = protocol;
    this.imei = imei;
    this.timeoutMs = Math.toIntExact(timeout.toMillis());
  }

  /** Нэг бичлэг илгээж ACK-ийг хүлээнэ. Алдаа гарвал холболтыг хаана. */
  public void send(Fix fix) throws IOException {
    try {
      Socket s = connected();
      Protocol.ClientSession cs = session();
      ByteBuf out = Unpooled.buffer();
      try {
        cs.writeData(out, List.of(fix));
        write(s, out);
      } finally {
        out.release();
      }
      Events events = new Events();
      await(s, cs, events, () -> events.acked > 0, "ACK");
    } catch (IOException | RuntimeException e) {
      close();
      throw e;
    }
  }

  private Socket connected() throws IOException {
    Socket s = socket;
    if (s != null) {
      return s;
    }
    s = new Socket();
    socket = s;
    s.connect(new InetSocketAddress(address.getHostString(), address.getPort()), timeoutMs);
    s.setTcpNoDelay(true);
    Protocol.ClientSession cs = protocol.newClientSession(imei);
    session = cs;
    in = Unpooled.buffer();
    if (protocol.hasLogin()) {
      ByteBuf out = Unpooled.buffer();
      try {
        cs.writeLogin(out);
        write(s, out);
      } finally {
        out.release();
      }
      Events events = new Events();
      await(s, cs, events, () -> events.loginAccepted, "Нэвтрэлтийн хариу");
    }
    return s;
  }

  private Protocol.ClientSession session() {
    Protocol.ClientSession cs = session;
    if (cs == null) {
      throw new IllegalStateException("холболтгүй");
    }
    return cs;
  }

  private static void write(Socket s, ByteBuf out) throws IOException {
    byte[] bytes = new byte[out.readableBytes()];
    out.readBytes(bytes);
    s.getOutputStream().write(bytes);
    s.getOutputStream().flush();
  }

  private void await(
      Socket s, Protocol.ClientSession cs, Events events, BooleanSupplier done, String what)
      throws IOException {
    ByteBuf buf = in;
    if (buf == null) {
      throw new IllegalStateException("холболтгүй");
    }
    long deadline = System.nanoTime() + timeoutMs * 1_000_000L;
    InputStream stream = s.getInputStream();
    while (!done.getAsBoolean()) {
      if (events.loginRejected) {
        throw new IOException("Gateway нэвтрэлтийг татгалзсан (IMEI бүртгэлгүй?): " + imei);
      }
      if (events.protocolError) {
        throw new IOException("Gateway-ийн хариу протоколд нийцэхгүй");
      }
      long left = (deadline - System.nanoTime()) / 1_000_000L;
      if (left <= 0) {
        throw new AckTimeoutException(what);
      }
      s.setSoTimeout((int) Math.max(1, left));
      int n;
      try {
        n = stream.read(chunk);
      } catch (SocketTimeoutException e) {
        throw new AckTimeoutException(what);
      }
      if (n < 0) {
        throw new IOException("Gateway холболтыг хаасан");
      }
      buf.writeBytes(chunk, 0, n);
      cs.decode(buf, events);
      buf.discardReadBytes();
    }
  }

  @Override
  public void close() {
    Socket s = socket;
    socket = null;
    session = null;
    ByteBuf buf = in;
    in = null;
    if (buf != null) {
      buf.release();
    }
    if (s != null) {
      try {
        s.close();
      } catch (IOException ignored) {
        // хаах үеийн алдаа — дараагийн илгээлтэд шинэ холболт
      }
    }
  }

  private static final class Events implements Protocol.Events {
    boolean loginAccepted;
    boolean loginRejected;
    boolean protocolError;
    int acked;

    @Override
    public void loginAccepted() {
      loginAccepted = true;
    }

    @Override
    public void loginRejected() {
      loginRejected = true;
    }

    @Override
    public void acknowledged(int count) {
      acked += count;
    }

    @Override
    public void protocolError() {
      protocolError = true;
    }
  }
}
