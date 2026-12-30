package mn.nomada.gateway.pipeline;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.google.protobuf.InvalidProtocolBufferException;
import io.netty.buffer.Unpooled;
import io.netty.channel.embedded.EmbeddedChannel;
import java.io.IOException;
import java.net.InetAddress;
import java.net.Socket;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import mn.nomada.gateway.Stats;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.command.CommandQueue;
import mn.nomada.gateway.kafka.LogSink;
import mn.nomada.gateway.protocol.TeltonikaSpec;
import mn.nomada.gateway.registry.DeviceRegistry;
import mn.nomada.gateway.registry.RegisteredDevice;
import mn.nomada.gateway.server.GatewayServer;
import mn.nomada.schemas.device.v1.ConnectionCloseReason;
import mn.nomada.schemas.device.v1.DeviceConnection;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** ADR-0046: холбогдсон, салсан, шалтгаан. */
class ConnectionTrackTest {

  private final DeviceRegistry registry = new DeviceRegistry();
  private final FakeSink sink = new FakeSink();
  private final List<DeviceConnection> events = new CopyOnWriteArrayList<>();
  private final LogSink log =
      (topic, key, value) -> {
        assertEquals(Topics.DEVICE_CONNECTIONS, topic);
        try {
          DeviceConnection event = DeviceConnection.parseFrom(value);
          assertEquals(event.getUnitId(), key);
          events.add(event);
        } catch (InvalidProtocolBufferException e) {
          throw new IllegalStateException(e);
        }
      };
  private EmbeddedChannel channel = new EmbeddedChannel();

  @BeforeEach
  void setUp() {
    Teltonika.register(registry, Teltonika.IMEI, true, 1);
    sink.autoComplete = true;
    channel = new EmbeddedChannel();
    new ProtocolPipeline(registry, sink, Teltonika.messages(), new Stats(), new CommandQueue(), log)
        .addTo(channel.pipeline(), new TeltonikaSpec());
  }

  private void send(byte[] bytes) {
    channel.writeInbound(Unpooled.wrappedBuffer(bytes));
    channel.runPendingTasks();
  }

  private ConnectionCloseReason lastReason() {
    channel.runPendingTasks();
    return events.get(events.size() - 1).getCloseReason();
  }

  @Test
  void opensWhenIdentifiedAndClosesWithCounts() throws Exception {
    assertTrue(events.isEmpty(), "танигдаагүй сокетыг бичихгүй");
    send(Teltonika.login(Teltonika.IMEI));
    byte[] frame = Teltonika.vectors().get(1);
    send(frame);
    assertEquals(1, events.size(), "фрейм бүрд бичихгүй");
    DeviceConnection opened = events.get(0);
    assertEquals(Teltonika.TENANT, opened.getTenantId());
    assertEquals(Teltonika.IMEI, opened.getDeviceIdentifier());
    assertEquals("teltonika", opened.getProtocol());
    assertEquals(1, opened.getSequence());
    assertFalse(opened.hasDisconnectedAt());

    channel.close();
    channel.runPendingTasks();
    assertEquals(2, events.size());
    DeviceConnection closed = events.get(1);
    assertEquals(opened.getConnectionId(), closed.getConnectionId());
    assertEquals(opened.getConnectedAt(), closed.getConnectedAt());
    assertEquals(2, closed.getSequence());
    assertEquals(2, closed.getMessages());
    assertEquals(Teltonika.recordCount(frame), closed.getRecords());
    assertTrue(closed.hasDisconnectedAt());
  }

  @Test
  void unknownDeviceLeavesNoHistory() {
    send(Teltonika.login("352098110100999"));
    channel.close();
    assertTrue(events.isEmpty());
  }

  @Test
  void networkErrorIsNotADeviceClose() throws Exception {
    send(Teltonika.login(Teltonika.IMEI));
    channel.pipeline().fireExceptionCaught(new IOException("Connection reset by peer"));
    assertEquals(ConnectionCloseReason.CONNECTION_CLOSE_REASON_NETWORK_ERROR, lastReason());
  }

  @Test
  void brokenDataAndRemovedDeviceHaveTheirOwnReasons() throws Exception {
    send(Teltonika.login(Teltonika.IMEI));
    byte[] broken = Teltonika.vectors().get(1).clone();
    broken[broken.length - 1] ^= 0x55;
    send(broken);
    assertEquals(ConnectionCloseReason.CONNECTION_CLOSE_REASON_DATA_ERROR, lastReason());

    setUp();
    send(Teltonika.login(Teltonika.IMEI));
    registry.apply(Teltonika.IMEI, null);
    send(Teltonika.vectors().get(1));
    assertEquals(ConnectionCloseReason.CONNECTION_CLOSE_REASON_DEVICE_REJECTED, lastReason());
  }

  @Test
  void kafkaFailureIsOurFault() throws Exception {
    send(Teltonika.login(Teltonika.IMEI));
    sink.throwOnSend = new IllegalStateException("kafka");
    send(Teltonika.vectors().get(1));
    assertEquals(ConnectionCloseReason.CONNECTION_CLOSE_REASON_SERVER_ERROR, lastReason());
  }

  @Test
  void refreshesWhileOpenAndSplitsWhenTheDeviceMoves() {
    Instant start = Instant.parse("2026-12-30T00:00:00Z");
    var track = new ConnectionTrack("teltonika", Teltonika.messages(), log, start, "10.0.0.1:1");
    var first = new RegisteredDevice("1", "t1", "u1", "teltonika", true, 1, 1);
    track.frame(first, 1, start);
    track.frame(first, 1, start.plus(Duration.ofMinutes(9)));
    assertEquals(1, events.size());
    track.frame(first, 1, start.plus(Duration.ofMinutes(10)));
    assertEquals(2, events.size());
    assertEquals(3, events.get(1).getMessages());

    // Төхөөрөмжийг өөр байгууллагын машинд шилжүүлсэн: хуучных нь түүх энд дуусна.
    var moved = new RegisteredDevice("1", "t2", "u2", "teltonika", true, 2, 1);
    track.frame(moved, 1, start.plus(Duration.ofMinutes(11)));
    assertEquals(4, events.size());
    assertEquals("u1", events.get(2).getUnitId());
    assertEquals(
        ConnectionCloseReason.CONNECTION_CLOSE_REASON_REASSIGNED, events.get(2).getCloseReason());
    assertEquals(3, events.get(2).getMessages());
    assertEquals("t2", events.get(3).getTenantId());
    assertEquals(1, events.get(3).getMessages());
    assertNotEquals(events.get(2).getConnectionId(), events.get(3).getConnectionId());
    assertEquals(
        start.plus(Duration.ofMinutes(11)).getEpochSecond(),
        events.get(3).getConnectedAt().getSeconds());
  }

  private ConnectionCloseReason overTcp(Duration idle, Close close) throws Exception {
    GatewayServer server =
        new GatewayServer(
            registry, sink, Teltonika.messages(), new Stats(), idle, new CommandQueue(), log);
    try (server;
        Socket socket =
            new Socket(
                InetAddress.getLoopbackAddress(),
                server.bind(new TeltonikaSpec(), "127.0.0.1", 0))) {
      socket.setSoTimeout(5_000);
      socket.getOutputStream().write(Teltonika.login(Teltonika.IMEI));
      assertEquals(1, socket.getInputStream().read());
      close.by(server, socket);
      for (int i = 0; i < 500 && events.size() < 2; i++) {
        Thread.sleep(10);
      }
      return events.get(1).getCloseReason();
    }
  }

  private interface Close {
    void by(GatewayServer server, Socket socket) throws Exception;
  }

  @Test
  void deviceClosesTheSocket() throws Exception {
    assertEquals(
        ConnectionCloseReason.CONNECTION_CLOSE_REASON_DEVICE_CLOSED,
        overTcp(GatewayServer.DEFAULT_IDLE, (server, socket) -> socket.close()));
  }

  @Test
  void silentDeviceTimesOut() throws Exception {
    assertEquals(
        ConnectionCloseReason.CONNECTION_CLOSE_REASON_IDLE_TIMEOUT,
        overTcp(Duration.ofSeconds(1), (server, socket) -> {}));
  }

  @Test
  void drainAndShutdownAreRestarts() throws Exception {
    assertEquals(
        ConnectionCloseReason.CONNECTION_CLOSE_REASON_GATEWAY_RESTART,
        overTcp(GatewayServer.DEFAULT_IDLE, (server, socket) -> server.drain(1000)));
    events.clear();
    assertEquals(
        ConnectionCloseReason.CONNECTION_CLOSE_REASON_GATEWAY_RESTART,
        overTcp(
            GatewayServer.DEFAULT_IDLE,
            (server, socket) -> server.shutdown(Duration.ofSeconds(5))));
  }
}
