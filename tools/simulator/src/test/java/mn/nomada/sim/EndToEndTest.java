package mn.nomada.sim;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.Unpooled;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.PrintStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import mn.nomada.sim.client.Report;
import mn.nomada.sim.client.SimConfig;
import mn.nomada.sim.client.Simulation;
import mn.nomada.sim.gt06.Gt06Codec;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.Protocol;
import mn.nomada.sim.proto.Protocols;
import mn.nomada.sim.sink.SinkServer;
import mn.nomada.sim.teltonika.AvlRecord;
import mn.nomada.sim.teltonika.TeltonikaCodec;
import mn.nomada.sim.wialon.WialonCodec;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

@Timeout(60)
class EndToEndTest {
  private static final PrintStream QUIET =
      new PrintStream(new ByteArrayOutputStream(), true, StandardCharsets.UTF_8);

  private static final Fix FIX =
      new Fix(1_765_000_000_000L, 47.9186, 106.9176, 1350, 271, 62, 11, true, 13_800, 98_765, 4);

  private static SimConfig config(int port, int count, Protocol protocol, Duration duration) {
    return new SimConfig(
        "127.0.0.1",
        port,
        count,
        protocol,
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

  @ParameterizedTest
  @ValueSource(
      strings = {
        "teltonika",
        "teltonika-8e",
        "gt06",
        "wialon",
        "h02",
        "gps103",
        "ruptela",
        "meitrack",
        "meitrack-ccc",
        "fifotrack",
        "fifotrack-a03"
      })
  void allRecordsReachTheSink(String name) throws Exception {
    Protocol protocol = Protocols.byName(name);
    try (SinkServer sink = new SinkServer("127.0.0.1", 0, protocol)) {
      int port = sink.start();
      Report r = new Simulation(config(port, 50, protocol, Duration.ofMillis(1500)), QUIET).run();
      assertTrue(r.lossless(), r.toJson());
      assertEquals(protocol.serverAcknowledgesData(), r.serverAck());
      assertTrue(r.generated() >= 50 * 10, r.toJson());
      assertEquals(50, r.connects(), r.toJson());
      assertEquals(0, r.disconnects(), r.toJson());
      assertEquals(0, r.ackMismatches(), r.toJson());
      assertEquals(0, sink.stats().malformed());
      assertEquals(50, sink.stats().logins());
      // GT06-д ACK байхгүй: сүүлийн пакет хаахаас өмнө sink-д уншигдсан эсэхийг хүлээнэ.
      long deadline = System.nanoTime() + 2_000_000_000L;
      while (sink.stats().records() < r.acked() && System.nanoTime() < deadline) {
        Thread.sleep(20);
      }
      assertEquals(r.acked(), sink.stats().records(), r.toJson());
    }
  }

  /**
   * Gateway унаж сэргэхэд төхөөрөмжүүд дахин холбогдож, хар хайрцгаа хоосолно. ACK-тай протоколд
   * алдагдалгүй (давхардал байж болно); GT06-д замд байсан пакет алдагдаж болохыг sink-ийн тоо
   * харуулна.
   */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "teltonika",
        "wialon",
        "gt06",
        "h02",
        "gps103",
        "ruptela",
        "meitrack",
        "meitrack-ccc",
        "fifotrack",
        "fifotrack-a03"
      })
  void survivesGatewayRestartAndFlushesBlackBox(String name) throws Exception {
    Protocol protocol = Protocols.byName(name);
    SinkServer first = new SinkServer("127.0.0.1", 0, protocol);
    int port = first.start();
    Simulation sim = new Simulation(config(port, 40, protocol, Duration.ofSeconds(4)), QUIET);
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
    try (SinkServer second = new SinkServer("127.0.0.1", port, protocol)) {
      second.start();
      Report r = run.get();
      assertTrue(r.lossless(), r.toJson());
      assertTrue(r.disconnects() >= 40, r.toJson());
      assertTrue(r.connects() >= 80, r.toJson());
      assertTrue(second.stats().records() > 0);
      if (protocol.serverAcknowledgesData()) {
        // Давхардал байж болно (ACK ирэхээс өмнө тасарсан пакет), гэхдээ дутуу байж болохгүй.
        assertTrue(before + second.stats().records() >= r.acked(), r.toJson());
      }
    }
  }

  /** TCP-г хүлээж аваад нэвтрэлтэд хариулахгүй gateway: төхөөрөмж тасалж дахин холбогдоно. */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "teltonika",
        "gt06",
        "wialon",
        "gps103",
        "ruptela",
        "meitrack-ccc",
        "fifotrack-a03"
      })
  void reconnectsWhenLoginIsNeverAnswered(String name) throws Exception {
    try (ServerSocket mute = new ServerSocket(0, 50, InetAddress.getLoopbackAddress())) {
      List<Socket> accepted = new CopyOnWriteArrayList<>();
      Thread acceptor =
          new Thread(() -> {
            try {
              while (true) {
                accepted.add(mute.accept()); // уншихгүй, хариулахгүй
              }
            } catch (IOException e) {
              // ServerSocket хаагдсан
            }
          });
      acceptor.setDaemon(true);
      acceptor.start();
      SimConfig c =
          new SimConfig(
              "127.0.0.1",
              mute.getLocalPort(),
              2,
              Protocols.byName(name),
              Duration.ofMillis(100),
              Duration.ofMillis(1500),
              Duration.ofMillis(200),
              1_000,
              List.of(),
              10_000,
              25,
              Duration.ofMillis(300), // нэвтрэлтийн хариуг ч мөн энэ хугацаанд хүлээнэ
              Duration.ofMillis(50),
              Duration.ofMillis(100),
              100_000_000L,
              7,
              Duration.ofSeconds(1));
      Report r = new Simulation(c, QUIET).run();
      assertTrue(r.ackTimeouts() >= 4, r.toJson());
      assertTrue(r.connects() >= 4, r.toJson()); // дахин холбогдсон
      assertEquals(0, r.acked(), r.toJson());
      assertTrue(!r.lossless(), r.toJson());
      for (Socket s : accepted) {
        s.close();
      }
    }
  }

  @Test
  void teltonikaSinkClosesConnectionOnBadCrcWithoutAck() throws Exception {
    try (SinkServer sink = new SinkServer("127.0.0.1", 0, Protocols.byName("teltonika"))) {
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

  @Test
  void gt06SinkAnswersLoginAndRejectsDataBeforeLogin() throws Exception {
    try (SinkServer sink = new SinkServer("127.0.0.1", 0, Protocols.byName("gt06"))) {
      int port = sink.start();
      try (Socket s = new Socket(InetAddress.getLoopbackAddress(), port)) {
        s.setSoTimeout(5_000);
        ByteBuf login = Unpooled.buffer();
        Gt06Codec.writeLogin(login, "001000000000007", 7);
        s.getOutputStream().write(bytes(login));
        byte[] reply = s.getInputStream().readNBytes(10);
        // 78 78 05 01 | serial 0007 | CRC | 0D 0A
        assertTrue(
            hex(reply).startsWith("787805010007") && hex(reply).endsWith("0d0a"), hex(reply));
        ByteBuf frame = Unpooled.wrappedBuffer(reply);
        assertEquals(7, Gt06Codec.readFrame(frame).serial());
      }
      try (Socket s = new Socket(InetAddress.getLoopbackAddress(), port)) {
        s.setSoTimeout(5_000);
        ByteBuf loc = Unpooled.buffer();
        Gt06Codec.writeLocation(loc, mn.nomada.sim.gt06.Gt06Location.of(FIX, 99, 1, 1, 1));
        s.getOutputStream().write(bytes(loc));
        assertEquals(-1, s.getInputStream().read(), "нэвтрэлтээс өмнөх өгөгдөлд холболт хаагдана");
      }
      assertEquals(1, sink.stats().malformed());
    }
  }

  @Test
  void wialonSinkAcknowledgesDataAndBlackBox() throws Exception {
    try (SinkServer sink = new SinkServer("127.0.0.1", 0, Protocols.byName("wialon"))) {
      int port = sink.start();
      try (Socket s = new Socket(InetAddress.getLoopbackAddress(), port)) {
        s.setSoTimeout(5_000);
        OutputStream out = s.getOutputStream();
        BufferedReader in =
            new BufferedReader(
                new InputStreamReader(s.getInputStream(), StandardCharsets.US_ASCII));
        out.write(WialonCodec.login("001000000000007", "NA").getBytes(StandardCharsets.US_ASCII));
        assertEquals("#AL#1", in.readLine());
        out.write(WialonCodec.data(FIX).getBytes(StandardCharsets.UTF_8));
        assertEquals("#AD#1", in.readLine());
        out.write(WialonCodec.blackBox(List.of(FIX, FIX, FIX)).getBytes(StandardCharsets.UTF_8));
        assertEquals("#AB#3", in.readLine());
        out.write("#P#\r\n".getBytes(StandardCharsets.US_ASCII));
        assertEquals("#AP#", in.readLine());
        String bad = WialonCodec.data(FIX).replace(";62;", ";63;"); // CRC таарахгүй
        out.write(bad.getBytes(StandardCharsets.UTF_8));
        assertEquals(null, in.readLine(), "буруу CRC-д холболт хаагдана");
      }
      assertEquals(4, sink.stats().records());
      assertEquals(1, sink.stats().malformed());
    }
  }

  private static byte[] bytes(ByteBuf buf) {
    byte[] b = new byte[buf.readableBytes()];
    buf.readBytes(b);
    return b;
  }

  private static String hex(byte[] b) {
    return io.netty.buffer.ByteBufUtil.hexDump(b);
  }
}
