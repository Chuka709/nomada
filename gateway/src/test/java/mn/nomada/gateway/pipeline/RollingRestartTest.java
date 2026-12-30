package mn.nomada.gateway.pipeline;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.netty.channel.epoll.Epoll;
import java.io.IOException;
import java.net.InetAddress;
import java.net.Socket;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import mn.nomada.gateway.Stats;
import mn.nomada.gateway.protocol.TeltonikaSpec;
import mn.nomada.gateway.registry.DeviceRegistry;
import mn.nomada.gateway.server.GatewayServer;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;

/** ADR-0039: хуучин gateway холболтуудаа аажмаар чөлөөлж, шинэ нь ижил портыг авна. */
class RollingRestartTest {

  private final List<Socket> sockets = new ArrayList<>();

  private static GatewayServer server(Stats stats) {
    DeviceRegistry registry = new DeviceRegistry();
    Teltonika.register(registry, Teltonika.IMEI, true, 1);
    FakeSink sink = new FakeSink();
    sink.autoComplete = true;
    return new GatewayServer(
        registry, sink, Teltonika.messages(), stats, GatewayServer.DEFAULT_IDLE);
  }

  private void connect(int port, int count) throws Exception {
    for (int i = 0; i < count; i++) {
      Socket socket = new Socket(InetAddress.getLoopbackAddress(), port);
      socket.setSoTimeout(5_000);
      sockets.add(socket);
      socket.getOutputStream().write(Teltonika.login(Teltonika.IMEI));
      assertEquals(1, socket.getInputStream().read());
    }
  }

  @Test
  void connectionsAreReleasedGraduallyNotAllAtOnce() throws Exception {
    Stats stats = new Stats();
    GatewayServer server = server(stats);
    connect(server.bind(new TeltonikaSpec(), "127.0.0.1", 0), 20);
    long started = System.nanoTime();
    Thread drain =
        Thread.ofPlatform()
            .start(() -> {
              try {
                server.drain(20);
              } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
              }
            });
    // Эхнийх шууд, сүүлийнх нь ~1 секундийн дараа хаагдана.
    assertEquals(-1, read(stats));
    assertTrue(stats.connections.get() > 5, "нэг дор хаагдлаа: " + stats.connections.get());
    drain.join(10_000);
    assertTrue(System.nanoTime() - started > Duration.ofMillis(900).toNanos());
    assertEquals(0, stats.connections.get());
    server.shutdown(Duration.ofSeconds(5));
    for (Socket socket : sockets) {
      assertEquals(-1, socket.getInputStream().read());
      socket.close();
    }
  }

  /** Аль нэг холболт хаагдтал хүлээнэ. */
  private static int read(Stats stats) throws InterruptedException {
    for (int i = 0; i < 500 && stats.connections.get() == 20; i++) {
      Thread.sleep(10);
    }
    return stats.connections.get() < 20 ? -1 : 0;
  }

  @Test
  void newServerSharesThePortBeforeTheOldOneStops() throws Exception {
    Assumptions.assumeTrue(Epoll.isAvailable());
    Stats newStats = new Stats();
    GatewayServer old = server(new Stats());
    int port = old.bind(new TeltonikaSpec(), "127.0.0.1", 0, true);
    try (GatewayServer next = server(newStats)) {
      assertThrows(
          IOException.class, () -> next.bind(new TeltonikaSpec(), "127.0.0.1", port, false));
      next.bind(new TeltonikaSpec(), "127.0.0.1", port, true);
      old.drain(1000);
      old.shutdown(Duration.ofSeconds(5));
      connect(port, 10);
      assertEquals(10, newStats.connections.get());
      for (Socket socket : sockets) {
        socket.close();
      }
    }
  }
}
