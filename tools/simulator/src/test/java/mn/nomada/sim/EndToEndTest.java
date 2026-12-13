package mn.nomada.sim;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.Unpooled;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.PrintStream;
import java.net.InetAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import mn.nomada.sim.client.Report;
import mn.nomada.sim.client.SimConfig;
import mn.nomada.sim.client.Simulation;
import mn.nomada.sim.sink.SinkServer;
import mn.nomada.sim.teltonika.AvlRecord;
import mn.nomada.sim.teltonika.TeltonikaCodec;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

@Timeout(60)
class EndToEndTest {
  private static final PrintStream QUIET =
      new PrintStream(new ByteArrayOutputStream(), true, StandardCharsets.UTF_8);

  private static SimConfig config(int port, int count, int codec, Duration duration) {
    return new SimConfig(
        "127.0.0.1",
        port,
        count,
        codec,
        Duration.ofMillis(100),
        duration,
        Duration.ofSeconds(15),
        1_000,
        List.of(),
        10_000,
        25,
        Duration.ofSeconds(5),
        Duration.ofMillis(50),
        Duration.ofMillis(400),
        100_000_000L,
        7,
        Duration.ofSeconds(1));
  }

  @Test
  void allRecordsAreAcknowledgedForBothCodecs() throws Exception {
    for (int codec : new int[] {TeltonikaCodec.CODEC_8, TeltonikaCodec.CODEC_8E}) {
      try (SinkServer sink = new SinkServer("127.0.0.1", 0)) {
        int port = sink.start();
        Report r = new Simulation(config(port, 50, codec, Duration.ofMillis(1500)), QUIET).run();
        assertTrue(r.lossless(), r.toJson());
        assertTrue(r.generated() >= 50 * 10, r.toJson());
        assertEquals(50, r.connects(), r.toJson());
        assertEquals(0, r.disconnects(), r.toJson());
        assertEquals(r.acked(), sink.stats().records());
        assertEquals(0, sink.stats().malformed());
        assertEquals(50, sink.stats().logins());
      }
    }
  }

  /** Gateway унаж сэргэхэд төхөөрөмжүүд дахин холбогдож, хар хайрцгаа хоосолно — алдагдалгүй. */
  @Test
  void survivesGatewayRestartAndFlushesBlackBox() throws Exception {
    SinkServer first = new SinkServer("127.0.0.1", 0);
    int port = first.start();
    Simulation sim =
        new Simulation(config(port, 40, TeltonikaCodec.CODEC_8, Duration.ofSeconds(4)), QUIET);
    CompletableFuture<Report> run =
        CompletableFuture.supplyAsync(() -> {
          try {
            return sim.run();
          } catch (InterruptedException e) {
            throw new IllegalStateException(e);
          }
        });
    Thread.sleep(1_000);
    first.close(); // gateway унав
    long before = first.stats().records();
    Thread.sleep(1_000); // энэ хугацаанд бичлэг хар хайрцагт хуримтлагдана
    try (SinkServer second = new SinkServer("127.0.0.1", port)) {
      second.start();
      Report r = run.get();
      assertTrue(r.lossless(), r.toJson());
      assertTrue(r.disconnects() >= 40, r.toJson());
      assertTrue(r.connects() >= 80, r.toJson());
      assertTrue(second.stats().records() > 0);
      // Давхардал байж болно (ACK ирэхээс өмнө тасарсан пакет), гэхдээ дутуу байж болохгүй.
      assertTrue(before + second.stats().records() >= r.acked(), r.toJson());
    }
  }

  @Test
  void sinkClosesConnectionOnBadCrcWithoutAck() throws Exception {
    try (SinkServer sink = new SinkServer("127.0.0.1", 0)) {
      int port = sink.start();
      try (Socket s = new Socket(InetAddress.getLoopbackAddress(), port)) {
        s.setSoTimeout(5_000);
        OutputStream out = s.getOutputStream();
        InputStream in = s.getInputStream();
        ByteBuf login = Unpooled.buffer();
        TeltonikaCodec.writeLogin(login, "001000000000007");
        out.write(bytes(login));
        assertEquals(TeltonikaCodec.LOGIN_ACCEPTED, in.read());

        AvlRecord rec = new AvlRecord(1L, 0, 1, 1, 0, 0, 0, 0, 0, 0, List.of(), List.of());
        ByteBuf good = Unpooled.buffer();
        TeltonikaCodec.writeAvl(good, TeltonikaCodec.CODEC_8, List.of(rec, rec));
        out.write(bytes(good));
        assertEquals(2, new DataInputStream(in).readInt());

        ByteBuf bad = Unpooled.buffer();
        TeltonikaCodec.writeAvl(bad, TeltonikaCodec.CODEC_8, List.of(rec));
        byte[] b = bytes(bad);
        b[b.length - 1] ^= 0x01;
        out.write(b);
        assertEquals(-1, in.read(), "ACK-гүйгээр холболт хаагдах ёстой");
      }
      assertEquals(1, sink.stats().malformed());
      assertEquals(1, sink.stats().packets());
    }
  }

  private static byte[] bytes(ByteBuf buf) {
    byte[] b = new byte[buf.readableBytes()];
    buf.readBytes(b);
    return b;
  }
}
