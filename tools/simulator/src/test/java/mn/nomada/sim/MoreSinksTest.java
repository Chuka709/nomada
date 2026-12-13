package mn.nomada.sim;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.ByteBufUtil;
import io.netty.buffer.Unpooled;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.List;
import mn.nomada.sim.gps103.Gps103Codec;
import mn.nomada.sim.h02.H02Codec;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.Protocols;
import mn.nomada.sim.ruptela.RuptelaCodec;
import mn.nomada.sim.sink.SinkServer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

/** H02, GPS103, Ruptela sink-ийн хариу ба татгалзлыг шууд socket-оор шалгана. */
@Timeout(30)
class MoreSinksTest {
  private static final Fix FIX =
      new Fix(1_765_000_000_000L, 47.9186, 106.9176, 1350, 271, 62, 11, true, 13_800, 98_765, 4);

  private static final String IMEI = "356307042441013";

  @Test
  void h02SinkCountsLocationsAnswersHeartbeatAndClosesOnGarbage() throws Exception {
    try (SinkServer sink = new SinkServer("127.0.0.1", 0, Protocols.byName("h02"))) {
      int port = sink.start();
      try (Socket s = new Socket(InetAddress.getLoopbackAddress(), port)) {
        s.setSoTimeout(5_000);
        OutputStream out = s.getOutputStream();
        String loc = H02Codec.Location.of(FIX, IMEI).format();
        // Хоёр мессеж нэг TCP хэсэгт, гуравдахь нь хоёр хэсэгт хуваагдаж ирнэ.
        out.write((loc + "\r\n" + loc).getBytes(StandardCharsets.US_ASCII));
        out.write(loc.substring(0, 20).getBytes(StandardCharsets.US_ASCII));
        out.flush();
        Thread.sleep(100);
        out.write(loc.substring(20).getBytes(StandardCharsets.US_ASCII));
        out.write(("*HQ," + IMEI + ",HTBT,100#").getBytes(StandardCharsets.US_ASCII));
        String heartbeat = "*HQ," + IMEI + ",HTBT#";
        assertEquals(heartbeat, read(s.getInputStream(), heartbeat.length()));
        out.write(loc.replace("4755.1160", "47x5.1160").getBytes(StandardCharsets.US_ASCII));
        assertEquals(-1, s.getInputStream().read(), "буруу координатад холболт хаагдана");
      }
      assertEquals(3, sink.stats().records());
      assertEquals(1, sink.stats().logins());
      assertEquals(1, sink.stats().malformed());
    }
  }

  @Test
  void gps103SinkRequiresLoginAndAnswersLoadAndOn() throws Exception {
    try (SinkServer sink = new SinkServer("127.0.0.1", 0, Protocols.byName("gps103"))) {
      int port = sink.start();
      try (Socket s = new Socket(InetAddress.getLoopbackAddress(), port)) {
        s.setSoTimeout(5_000);
        OutputStream out = s.getOutputStream();
        out.write(Gps103Codec.login(IMEI).getBytes(StandardCharsets.US_ASCII));
        assertEquals("LOAD", read(s.getInputStream(), 4));
        out.write((IMEI + ";").getBytes(StandardCharsets.US_ASCII));
        assertEquals("ON", read(s.getInputStream(), 2));
        String loc = Gps103Codec.Location.of(FIX, IMEI).format() + ";";
        out.write((loc + loc).getBytes(StandardCharsets.US_ASCII));
        String other = Gps103Codec.Location.of(FIX, "359710045559474").format() + ";";
        out.write(other.getBytes(StandardCharsets.US_ASCII));
        assertEquals(-1, s.getInputStream().read(), "өөр IMEI-д холболт хаагдана");
      }
      try (Socket s = new Socket(InetAddress.getLoopbackAddress(), port)) {
        s.setSoTimeout(5_000);
        String loc = Gps103Codec.Location.of(FIX, IMEI).format() + ";";
        s.getOutputStream().write(loc.getBytes(StandardCharsets.US_ASCII));
        assertEquals(-1, s.getInputStream().read(), "нэвтрэлтээс өмнөх өгөгдөлд хаагдана");
      }
      assertEquals(2, sink.stats().records());
      assertEquals(1, sink.stats().logins());
      assertEquals(2, sink.stats().malformed());
    }
  }

  @Test
  void ruptelaSinkAcknowledgesEachRecordPacketAndClosesOnBadCrc() throws Exception {
    try (SinkServer sink = new SinkServer("127.0.0.1", 0, Protocols.byName("ruptela"))) {
      int port = sink.start();
      try (Socket s = new Socket(InetAddress.getLoopbackAddress(), port)) {
        s.setSoTimeout(5_000);
        OutputStream out = s.getOutputStream();
        out.write(frame(List.of(FIX, FIX, FIX)));
        out.write(frame(List.of(FIX)));
        byte[] ack = ByteBufUtil.decodeHexDump("0002640113bc");
        assertArrayEquals(ack, s.getInputStream().readNBytes(6));
        assertArrayEquals(ack, s.getInputStream().readNBytes(6));
        byte[] bad = frame(List.of(FIX));
        bad[bad.length / 2] ^= 0x01;
        out.write(bad);
        assertEquals(-1, s.getInputStream().read(), "буруу CRC-д ACK-гүй хаагдана");
      }
      assertEquals(4, sink.stats().records());
      assertEquals(2, sink.stats().packets());
      assertEquals(1, sink.stats().logins());
      assertEquals(1, sink.stats().malformed());
    }
  }

  /** Хэмжээний хязгаарыг төгсгөлтэйгөө нэг read-д ирсэн мессеж ч тойрохгүй. */
  @Test
  void textSinkRejectsOverlongMessageEvenWithTerminator() throws Exception {
    try (SinkServer sink = new SinkServer("127.0.0.1", 0, Protocols.byName("h02"))) {
      int port = sink.start();
      try (Socket s = new Socket(InetAddress.getLoopbackAddress(), port)) {
        s.setSoTimeout(5_000);
        String loc = H02Codec.Location.of(FIX, IMEI).format();
        String big = loc.replace("FFFFFBFF#", "FFFFFBFF," + "0".repeat(H02Codec.MAX_MESSAGE) + "#");
        s.getOutputStream().write(big.getBytes(StandardCharsets.US_ASCII));
        assertEquals(-1, s.getInputStream().read());
      }
      assertEquals(0, sink.stats().records());
      assertEquals(1, sink.stats().malformed());
    }
  }

  /** Traccar-ийн 1024 байтаас урт Ruptela фреймийг бүтэн ирэхийг хүлээлгүй татгалзана. */
  @Test
  void ruptelaSinkRejectsFrameLongerThanTraccarLimit() throws Exception {
    try (SinkServer sink = new SinkServer("127.0.0.1", 0, Protocols.byName("ruptela"))) {
      int port = sink.start();
      try (Socket s = new Socket(InetAddress.getLoopbackAddress(), port)) {
        s.setSoTimeout(5_000);
        s.getOutputStream().write(new byte[] {0x04, 0x00}); // урт 1024 → фрейм 1028
        assertEquals(-1, s.getInputStream().read());
      }
      assertEquals(1, sink.stats().malformed());
    }
  }

  private static byte[] frame(List<Fix> fixes) {
    ByteBuf b = Unpooled.buffer();
    RuptelaCodec.writeRecords(b, IMEI, fixes);
    return ByteBufUtil.getBytes(b);
  }

  private static String read(InputStream in, int n) throws java.io.IOException {
    return new String(in.readNBytes(n), StandardCharsets.US_ASCII);
  }
}
