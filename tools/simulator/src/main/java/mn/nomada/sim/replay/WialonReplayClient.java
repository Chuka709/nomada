package mn.nomada.sim.replay;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import mn.nomada.sim.wialon.WialonCodec;

/**
 * Нэг IMEI-ийн Wialon IPS 2.0 холболт (blocking): нэвтэрч, бичлэгийг {@code #B#} багцаар илгээж
 * {@code #AB#тоо}-г хүлээнэ. Нэг багц нэг баталгаа — gateway Kafka-д бичээгүй бол дараагийнхыг
 * илгээхгүй.
 */
final class WialonReplayClient implements AutoCloseable {
  private final Socket socket;
  private final BufferedReader in;
  private final OutputStream out;

  WialonReplayClient(String host, int port, String imei, String password, Duration timeout)
      throws IOException {
    socket = new Socket();
    try {
      int ms = Math.toIntExact(timeout.toMillis());
      socket.connect(new InetSocketAddress(host, port), ms);
      socket.setSoTimeout(ms);
      socket.setTcpNoDelay(true);
      in =
          new BufferedReader(
              new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
      out = socket.getOutputStream();
      login(imei, password);
    } catch (IOException | RuntimeException e) {
      socket.close();
      throw e;
    }
  }

  private void login(String imei, String password) throws IOException {
    String reply;
    try {
      reply = exchange(WialonCodec.login(imei, password));
    } catch (IOException e) {
      // Gateway бүртгэлгүй IMEI эсвэл идэвхгүй машины холболтыг хариугүй хаадаг.
      throw new IOException(
          "Нэвтрэлтийн үед холболт хаагдсан — IMEI "
              + imei
              + " бүртгэлтэй, машин идэвхтэй эсэхийг шалга",
          e);
    }
    if (!reply.equals("#AL#1")) {
      throw new IOException(
          "Нэвтрэлтийг татгалзсан (" + reply + ") — IMEI " + imei + " бүртгэлтэй эсэхийг шалга");
    }
  }

  /** Багцыг илгээж gateway-ийн баталгаажуулсан бичлэгийн тоог буцаана. */
  int send(List<String> records) throws IOException {
    String reply = exchange(WialonCodec.blackBoxRecords(records));
    if (!reply.startsWith("#AB#")) {
      throw new IOException("Хар хайрцгийн хариу буруу: " + reply);
    }
    try {
      return Integer.parseInt(reply.substring(4).trim());
    } catch (NumberFormatException e) {
      throw new IOException("Хар хайрцгийн хариу буруу: " + reply, e);
    }
  }

  private String exchange(String message) throws IOException {
    out.write(message.getBytes(StandardCharsets.UTF_8));
    out.flush();
    try {
      String line = in.readLine();
      if (line == null) {
        throw new IOException("Gateway холболтыг хаасан");
      }
      return line.trim();
    } catch (SocketTimeoutException e) {
      throw new IOException("Gateway хугацаандаа хариулсангүй", e);
    }
  }

  @Override
  public void close() throws IOException {
    socket.close();
  }
}
