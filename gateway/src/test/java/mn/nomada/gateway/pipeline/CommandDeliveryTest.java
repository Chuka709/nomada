package mn.nomada.gateway.pipeline;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.google.protobuf.InvalidProtocolBufferException;
import com.google.protobuf.Timestamp;
import io.netty.buffer.ByteBuf;
import io.netty.buffer.ByteBufUtil;
import io.netty.channel.embedded.EmbeddedChannel;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.HexFormat;
import java.util.List;
import java.util.Objects;
import java.util.concurrent.TimeUnit;
import mn.nomada.gateway.Stats;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.command.CommandQueue;
import mn.nomada.gateway.kafka.LogSink;
import mn.nomada.gateway.protocol.Gt06Spec;
import mn.nomada.gateway.protocol.ProtocolSpec;
import mn.nomada.gateway.protocol.TeltonikaSpec;
import mn.nomada.gateway.registry.DeviceRegistry;
import mn.nomada.schemas.device.v1.CommandResultStatus;
import mn.nomada.schemas.device.v1.DeviceCommand;
import mn.nomada.schemas.device.v1.DeviceCommandResult;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** ADR-0015: Kafka-д SENT бичигдсэний дараа л сокет руу; хариуг RESPONDED болгоно. */
class CommandDeliveryTest {

  private final DeviceRegistry registry = new DeviceRegistry();
  private final FakeSink sink = new FakeSink();
  private final Stats stats = new Stats();
  private final CommandQueue queue = new CommandQueue();
  private EmbeddedChannel channel = new EmbeddedChannel();

  @BeforeEach
  void setUp() {
    Teltonika.register(registry, Teltonika.IMEI, true, 1);
    channel = connect(new TeltonikaSpec());
  }

  private EmbeddedChannel connect(ProtocolSpec spec) {
    EmbeddedChannel ch = new EmbeddedChannel();
    new ProtocolPipeline(registry, sink, Teltonika.messages(), stats, queue, LogSink.NONE)
        .addTo(ch.pipeline(), spec);
    return ch;
  }

  private void send(byte[] bytes) {
    channel.writeInbound(io.netty.buffer.Unpooled.wrappedBuffer(bytes));
    channel.runPendingTasks();
  }

  private void complete() {
    sink.completeAll();
    channel.runPendingTasks();
  }

  private byte @Nullable [] reply() {
    Object msg;
    while ((msg = channel.readOutbound()) != null) {
      if (msg instanceof ByteBuf buf) {
        try {
          if (buf.isReadable()) {
            return ByteBufUtil.getBytes(buf);
          }
        } finally {
          buf.release();
        }
      }
    }
    return null;
  }

  private void login() {
    send(Teltonika.login(Teltonika.IMEI));
    assertArrayEquals(new byte[] {1}, reply());
  }

  private static DeviceCommand command(String id, String protocol, String text) {
    Instant now = Instant.now();
    return DeviceCommand.newBuilder()
        .setCommandId(id)
        .setTenantId(Teltonika.TENANT)
        .setUnitId(Teltonika.UNIT)
        .setDeviceIdentifier(Teltonika.IMEI)
        .setProtocol(protocol)
        .setType("custom")
        .setText(text)
        .setCreatedAt(Timestamp.newBuilder().setSeconds(now.getEpochSecond()))
        .setExpiresAt(
            Timestamp.newBuilder().setSeconds(now.plus(Duration.ofHours(1)).getEpochSecond()))
        .build();
  }

  private List<DeviceCommandResult> results() {
    return sink.topic(Topics.DEVICE_COMMAND_RESULTS).stream()
        .map(s -> {
          try {
            return DeviceCommandResult.parseFrom(s.value());
          } catch (InvalidProtocolBufferException e) {
            throw new AssertionError(e);
          }
        })
        .toList();
  }

  /** Teltonika Codec 12 хариу (type 6): төхөөрөмж → сервер. */
  static byte[] codec12Response(String text) {
    byte[] body = text.getBytes(StandardCharsets.US_ASCII);
    ByteBuffer data = ByteBuffer.allocate(3 + 4 + body.length + 1);
    data.put((byte) 0x0C).put((byte) 1).put((byte) 6).putInt(body.length).put(body).put((byte) 1);
    byte[] d = data.array();
    return ByteBuffer.allocate(8 + d.length + 4)
        .putInt(0)
        .putInt(d.length)
        .put(d)
        .putInt(Teltonika.crc16Arc(d, 0, d.length))
        .array();
  }

  private static byte[] encoded(ProtocolSpec spec, String text) {
    ByteBuf buf = (ByteBuf) Objects.requireNonNull(spec.encodeCommand(text));
    try {
      return ByteBufUtil.getBytes(buf);
    } finally {
      buf.release();
    }
  }

  @Test
  void retiringWaitsForTheReplyAndTakesNoNewCommand() {
    login();
    queue.onCommand(command("c1", "teltonika", "getinfo"), Instant.now());
    channel.runPendingTasks();
    complete(); // SENT → сокет руу
    channel.pipeline().fireUserEventTriggered(FrameGate.RETIRE);
    channel.runPendingTasks();
    assertTrue(channel.isActive(), "командын хариуг хүлээнэ");

    // Хариу өөр instance-д ирсэн: Kafka-гаар мэдмэгц хаана.
    queue.onResult(
        DeviceCommandResult.newBuilder()
            .setCommandId("c1")
            .setDeviceIdentifier(Teltonika.IMEI)
            .setStatus(CommandResultStatus.COMMAND_RESULT_STATUS_RESPONDED)
            .build());
    queue.onCommand(command("c2", "teltonika", "getver"), Instant.now());
    channel.advanceTimeBy(1, TimeUnit.SECONDS);
    channel.runScheduledPendingTasks();
    channel.runPendingTasks();
    assertFalse(channel.isActive());
    assertEquals(
        List.of("c1"),
        results().stream().map(DeviceCommandResult::getCommandId).distinct().toList(),
        "шинэ командыг дараагийн instance илгээнэ");
  }

  @Test
  void encodersMatchTraccarVectors() {
    // Traccar-ийн TeltonikaProtocolEncoderTest, Gt06ProtocolEncoderTest (Relay,1# = engineStop).
    assertEquals(
        "00000000000000140c01050000000c7365746469676f7574203131010000bed5",
        HexFormat.of().formatHex(encoded(new TeltonikaSpec(), "setdigout 11")));
    assertEquals(
        "787812800c0000000052656c61792c312300009dee0d0a",
        HexFormat.of().formatHex(encoded(new Gt06Spec(), "Relay,1#")));
  }

  @Test
  void commandGoesOutOnlyAfterSentIsInKafkaAndTheReplyBecomesResponded() {
    login();
    queue.onCommand(command("c1", "teltonika", "getgps"), Instant.now());
    channel.runPendingTasks();

    assertEquals(1, results().size());
    assertEquals(CommandResultStatus.COMMAND_RESULT_STATUS_SENT, results().get(0).getStatus());
    assertEquals(Teltonika.UNIT, results().get(0).getUnitId());
    assertNull(reply(), "Kafka баталгаажуулахаас өмнө илгээхгүй");

    complete();
    assertArrayEquals(encoded(new TeltonikaSpec(), "getgps"), reply());
    assertEquals(1, stats.commandsSent.sum());

    send(codec12Response("GPS:1 Sat:9 Lat:47.918 Long:106.917"));
    List<DeviceCommandResult> results = results();
    assertEquals(2, results.size());
    DeviceCommandResult responded = results.get(1);
    assertEquals(CommandResultStatus.COMMAND_RESULT_STATUS_RESPONDED, responded.getStatus());
    assertEquals("c1", responded.getCommandId());
    assertEquals("GPS:1 Sat:9 Lat:47.918 Long:106.917", responded.getResponse());
    assertEquals(1, sink.topic(Topics.RAW_PACKETS).size(), "хариуны түүхий пакет хадгалагдана");

    send(codec12Response("GPS:1 again"));
    assertEquals(2, results().size(), "хүлээгдэж буй командгүй хариу — үр дүн биш");
  }

  @Test
  void commandQueuedBeforeTheDeviceConnectsIsSentAfterLogin() {
    queue.onCommand(command("c1", "teltonika", "getver"), Instant.now());
    channel.runPendingTasks();
    assertTrue(results().isEmpty());

    login();
    assertEquals(1, results().size());
    complete();
    assertArrayEquals(encoded(new TeltonikaSpec(), "getver"), reply());
  }

  @Test
  void kafkaFailureKeepsTheCommandForTheNextFrame() throws Exception {
    login();
    queue.onCommand(command("c1", "teltonika", "getgps"), Instant.now());
    channel.runPendingTasks();
    sink.topic(Topics.DEVICE_COMMAND_RESULTS)
        .get(0)
        .future()
        .completeExceptionally(new IllegalStateException("broker"));
    channel.runPendingTasks();
    assertNull(reply(), "SENT бичигдээгүй — илгээхгүй");

    byte[] frame = Teltonika.vectors().get(1);
    send(frame);
    complete();
    assertEquals(2, results().size(), "дараагийн фреймд дахин оролдсон");
    byte[] ack = reply();
    assertArrayEquals(new byte[] {0, 0, 0, (byte) Teltonika.recordCount(frame)}, ack);
    assertArrayEquals(encoded(new TeltonikaSpec(), "getgps"), reply(), "ACK-ийн дараа команд");
  }

  @Test
  void unsupportedCommandFailsWithoutWriting() {
    login();
    queue.onCommand(command("c1", "gt06", "WHERE#"), Instant.now());
    channel.runPendingTasks();
    List<DeviceCommandResult> results = results();
    assertEquals(1, results.size());
    assertEquals(CommandResultStatus.COMMAND_RESULT_STATUS_FAILED, results.get(0).getStatus());
    assertTrue(results.get(0).getError().contains("teltonika"));
    assertNull(reply());
    assertEquals(0, queue.size());
  }

  @Test
  void closedSocketAfterSentReportsFailure() {
    login();
    queue.onCommand(command("c1", "teltonika", "getgps"), Instant.now());
    channel.runPendingTasks();
    channel.close();
    complete();
    List<DeviceCommandResult> results = results();
    assertEquals(2, results.size());
    assertEquals(CommandResultStatus.COMMAND_RESULT_STATUS_FAILED, results.get(1).getStatus());
  }
}
