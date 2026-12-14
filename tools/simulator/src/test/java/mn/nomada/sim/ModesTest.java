package mn.nomada.sim;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.PrintStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import mn.nomada.sim.client.Report;
import mn.nomada.sim.client.Scenario;
import mn.nomada.sim.client.SimConfig;
import mn.nomada.sim.client.Simulation;
import mn.nomada.sim.proto.MalformedPacketException;
import mn.nomada.sim.proto.Protocol;
import mn.nomada.sim.proto.Protocols;
import mn.nomada.sim.sink.SinkServer;
import mn.nomada.sim.wialon.WialonCodec;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** Туршилтын горимууд sink-ийн эсрэг: алдагдалгүй байх, хэмжилт бөглөгдөх. */
@Timeout(60)
class ModesTest {
  private static final PrintStream QUIET =
      new PrintStream(new ByteArrayOutputStream(), true, StandardCharsets.UTF_8);

  private static SimConfig config(int port, Protocol protocol, Duration duration, Scenario sc) {
    return new SimConfig(
        "127.0.0.1",
        port,
        30,
        protocol,
        Duration.ofMillis(100),
        duration,
        Duration.ofSeconds(15),
        1_000,
        List.of(),
        10_000,
        25,
        Duration.ofSeconds(2),
        Duration.ofMillis(50),
        Duration.ofMillis(200),
        100_000_000L,
        7,
        Duration.ofSeconds(1),
        sc);
  }

  private static Report runAgainstSink(String name, Duration duration, Scenario sc)
      throws Exception {
    Protocol protocol = Protocols.byName(name);
    try (SinkServer sink = new SinkServer("127.0.0.1", 0, protocol)) {
      int port = sink.start();
      Report r = new Simulation(config(port, protocol, duration, sc), QUIET).run();
      assertTrue(r.lossless(), r.toJson());
      assertEquals(0, r.malformedAccepted(), r.toJson());
      return r;
    }
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "teltonika",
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
  void blackBoxOutageIsFlushedAfterReconnect(String name) throws Exception {
    Scenario sc =
        new Scenario(
            Scenario.Mode.BLACKBOX,
            Duration.ofSeconds(1),
            Duration.ofSeconds(1),
            1.0,
            Duration.ZERO);
    Report r = runAgainstSink(name, Duration.ofSeconds(4), sc);
    assertEquals("blackbox", r.mode());
    assertEquals(30, r.disrupted(), r.toJson());
    assertTrue(r.disconnects() >= 30, r.toJson());
    assertTrue(r.reconnectMs() >= 0, r.toJson());
    assertTrue(r.flushMs() >= r.reconnectMs(), r.toJson()); // хоослох нь дахин нэвтэрснээс хойш
    // 1 сек сүлжээгүй, 100 мс давтамж: төхөөрөмж бүр ~10 бичлэгийг нэг пакетаар (≤25) хоосолно.
    if (Protocols.byName(name).maxBatch() > 1) { // GT06: нэг пакетад нэг бичлэг
      assertTrue(r.packetsSent() < r.generated(), r.toJson());
    }
  }

  @Test
  void partialBlackBoxAffectsOnlyShare() throws Exception {
    Scenario sc =
        new Scenario(
            Scenario.Mode.BLACKBOX,
            Duration.ofSeconds(1),
            Duration.ofSeconds(1),
            0.5,
            Duration.ZERO);
    Report r = runAgainstSink("teltonika", Duration.ofSeconds(3), sc);
    assertEquals(15, r.disrupted(), r.toJson());
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "teltonika",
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
  void reconnectStormRecovers(String name) throws Exception {
    Scenario sc =
        new Scenario(Scenario.Mode.STORM, Duration.ofSeconds(1), Duration.ZERO, 1.0, Duration.ZERO);
    Report r = runAgainstSink(name, Duration.ofSeconds(3), sc);
    assertEquals(30, r.disrupted(), r.toJson());
    assertTrue(r.connects() >= 60, r.toJson());
    assertTrue(r.reconnectMs() >= 0, r.toJson());
  }

  @Test
  void lateRecordsAreDeliveredToo() throws Exception {
    Scenario sc =
        new Scenario(Scenario.Mode.LATE, Duration.ZERO, Duration.ZERO, 0.5, Duration.ofHours(1));
    Report r = runAgainstSink("wialon", Duration.ofSeconds(2), sc);
    assertTrue(r.late() > r.generated() / 4, r.toJson());
    assertTrue(r.late() < r.generated(), r.toJson());
    assertEquals(-1, r.reconnectMs());
  }

  /** Sink эвдэрсэн пакет бүрд холболтыг хаана; бодит бичлэг дахин холбогдоод хүрнэ. */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "teltonika",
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
  void malformedPacketsAreRejectedWithoutLosingRecords(String name) throws Exception {
    Scenario sc =
        new Scenario(Scenario.Mode.MALFORMED, Duration.ZERO, Duration.ZERO, 0.2, Duration.ZERO);
    Report r = runAgainstSink(name, Duration.ofSeconds(3), sc);
    assertTrue(r.malformedSent() >= 10, r.toJson());
    assertTrue(r.disconnects() >= r.malformedSent() / 2, r.toJson());
    // Хариугүй протоколд (GT06, H02, GPS103) probe timeout ч холболтыг хаадаг — sink өөрөө
    // татгалзсаныг (хаасныг) тусад нь шалгана, эс бөгөөс sink-ийн шалгалт эвдэрсэн ч тест ногоон.
    assertEquals(0, r.malformedUnanswered(), r.toJson());
    assertEquals(r.malformedSent(), r.malformedRejected(), r.toJson());
  }

  /** CRC шалгадаггүй «gateway» (Wialon: бүгдэд #AD#1) — симулятор үүнийг илрүүлэх ёстой. */
  @Test
  void detectsGatewayThatAcceptsMalformedPackets() throws Exception {
    try (ServerSocket server = new ServerSocket(0, 50, InetAddress.getLoopbackAddress())) {
      Thread t =
          new Thread(() -> {
            try {
              while (true) {
                Socket s = server.accept();
                Thread.ofVirtual().start(() -> answerEverything(s));
              }
            } catch (IOException e) {
              // ServerSocket хаагдсан
            }
          });
      t.setDaemon(true);
      t.start();
      Scenario sc =
          new Scenario(Scenario.Mode.MALFORMED, Duration.ZERO, Duration.ZERO, 0.3, Duration.ZERO);
      Report r =
          new Simulation(
                  config(
                      server.getLocalPort(), Protocols.byName("wialon"), Duration.ofSeconds(2), sc),
                  QUIET)
              .run();
      assertTrue(r.malformedAccepted() > 0, r.toJson());
      assertEquals(r.malformedSent(), r.malformedAccepted(), r.toJson());
      assertTrue(r.lossless(), r.toJson()); // эвдэрсэн нь хуулбар — бодит бичлэг алдагдаагүй
    }
  }

  /**
   * CRC шалгаж, эвдэрсэнд {@code #AB#0} (0 бичлэг) гэж хариулдаг gateway — зөв татгалзалт;
   * симулятор үүнийг «хүлээж авсан» гэж андуурах ёсгүй, холболт ч тасрахгүй.
   */
  @Test
  void zeroRecordAckIsRejectionNotAcceptance() throws Exception {
    try (ServerSocket server = new ServerSocket(0, 50, InetAddress.getLoopbackAddress())) {
      Thread t =
          new Thread(() -> {
            try {
              while (true) {
                Socket s = server.accept();
                Thread.ofVirtual().start(() -> answerWithCrcCheck(s));
              }
            } catch (IOException e) {
              // ServerSocket хаагдсан
            }
          });
      t.setDaemon(true);
      t.start();
      Scenario sc =
          new Scenario(Scenario.Mode.MALFORMED, Duration.ZERO, Duration.ZERO, 0.3, Duration.ZERO);
      Report r =
          new Simulation(
                  config(
                      server.getLocalPort(), Protocols.byName("wialon"), Duration.ofSeconds(2), sc),
                  QUIET)
              .run();
      assertTrue(r.malformedSent() > 0, r.toJson());
      assertEquals(0, r.malformedAccepted(), r.toJson());
      assertEquals(r.malformedSent(), r.malformedRejected(), r.toJson());
      assertEquals(0, r.disconnects(), r.toJson());
      assertTrue(r.lossless(), r.toJson());
    }
  }

  private static void answerWithCrcCheck(Socket s) {
    try (s;
        BufferedReader in =
            new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.UTF_8));
        OutputStream out = s.getOutputStream()) {
      String line;
      while ((line = in.readLine()) != null) {
        String reply;
        try {
          WialonCodec.Message m = WialonCodec.parse(line);
          reply =
              switch (m.type()) {
                case "L" -> "#AL#1";
                case "B" -> "#AB#" + m.records().size();
                default -> "#AD#1";
              };
        } catch (MalformedPacketException e) {
          reply = "#AB#0";
        }
        out.write((reply + "\r\n").getBytes(StandardCharsets.US_ASCII));
        out.flush();
      }
    } catch (IOException e) {
      // симулятор хаасан
    }
  }

  private static void answerEverything(Socket s) {
    try (s;
        BufferedReader in =
            new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.UTF_8));
        OutputStream out = s.getOutputStream()) {
      String line;
      while ((line = in.readLine()) != null) {
        String reply =
            line.startsWith("#L#")
                ? "#AL#1"
                : line.startsWith("#B#") ? "#AB#" + count(line) : "#AD#1";
        out.write((reply + "\r\n").getBytes(StandardCharsets.US_ASCII));
        out.flush();
      }
    } catch (IOException e) {
      // симулятор хаасан
    }
  }

  private static int count(String blackBox) {
    return blackBox.split("\\|", -1).length - 1;
  }

  @Test
  void outageMustFitInsideDuration() {
    Scenario sc =
        new Scenario(
            Scenario.Mode.BLACKBOX,
            Duration.ofSeconds(10),
            Duration.ofSeconds(30),
            1,
            Duration.ZERO);
    assertThrows(
        IllegalArgumentException.class,
        () -> config(5027, Protocols.byName("gt06"), Duration.ofSeconds(30), sc));
    config(5027, Protocols.byName("gt06"), Duration.ZERO, sc); // Ctrl-C хүртэл — зөв
    // 30 төхөөрөмж / 1000 секундэд = 30 мс ramp: түүнээс өмнө тасалбал ramp-ийг хэмжинэ.
    Scenario early =
        new Scenario(Scenario.Mode.STORM, Duration.ofMillis(20), Duration.ZERO, 1, Duration.ZERO);
    assertThrows(
        IllegalArgumentException.class,
        () -> config(5027, Protocols.byName("gt06"), Duration.ZERO, early));
    // Storm нь --outage-ийг үл тооно (Main.Run.scenario() 0 болгоно)
    Scenario storm =
        new Scenario(Scenario.Mode.STORM, Duration.ofSeconds(10), Duration.ZERO, 1, Duration.ZERO);
    config(5027, Protocols.byName("gt06"), Duration.ofSeconds(20), storm);
    assertThrows(
        IllegalArgumentException.class,
        () -> new Scenario(Scenario.Mode.LATE, Duration.ZERO, Duration.ZERO, 2, Duration.ZERO));
  }
}
