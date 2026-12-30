package mn.nomada.gateway.pipeline;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.DataInputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.Socket;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.UUID;
import mn.nomada.gateway.Main;
import mn.nomada.gateway.Stats;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.command.CommandLoader;
import mn.nomada.gateway.command.CommandQueue;
import mn.nomada.gateway.kafka.KafkaRecordSink;
import mn.nomada.gateway.kafka.LogSink;
import mn.nomada.gateway.protocol.TeltonikaSpec;
import mn.nomada.gateway.registry.DeviceRegistry;
import mn.nomada.gateway.registry.RegistryLoader;
import mn.nomada.gateway.server.GatewayServer;
import mn.nomada.schemas.device.v1.CommandResultStatus;
import mn.nomada.schemas.device.v1.DeviceCommand;
import mn.nomada.schemas.device.v1.DeviceCommandResult;
import mn.nomada.schemas.telemetry.v1.RawPacket;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.schemas.telemetry.v1.UndecodedPacket;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.apache.kafka.clients.admin.Admin;
import org.apache.kafka.clients.admin.AdminClientConfig;
import org.apache.kafka.clients.admin.NewTopic;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.ProducerConfig;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;
import org.apache.kafka.common.serialization.ByteArraySerializer;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.apache.kafka.common.serialization.StringSerializer;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.kafka.KafkaContainer;
import picocli.CommandLine;

/**
 * Бодит Kafka (infra/local-тэй ижил image): бүртгэл → TCP → raw.packets + telemetry.decoded → ACK.
 * Docker байхгүй бол алгасна.
 */
@Testcontainers(disabledWithoutDocker = true)
class KafkaEndToEndTest {

  @Container static final KafkaContainer KAFKA = new KafkaContainer("apache/kafka:4.2.0");

  private static final long IMEI_BASE = 42;
  private static DeviceRegistry registry = new DeviceRegistry();
  private static RegistryLoader loader;
  private static final CommandQueue COMMANDS = new CommandQueue();
  private static CommandLoader commandLoader;
  private static KafkaRecordSink sink;
  private static GatewayServer server;
  private static final Stats STATS = new Stats();
  private static int port;

  @BeforeAll
  static void start() throws Exception {
    String bootstrap = KAFKA.getBootstrapServers();
    try (Admin admin =
        Admin.create(Map.of(AdminClientConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrap))) {
      admin
          .createTopics(
              List.of(
                  new NewTopic(Topics.RAW_PACKETS, 3, (short) 1),
                  new NewTopic(Topics.TELEMETRY_DECODED, 3, (short) 1),
                  new NewTopic(Topics.RAW_UNDECODED, 1, (short) 1),
                  new NewTopic(Topics.DEVICE_COMMANDS, 3, (short) 1),
                  new NewTopic(Topics.DEVICE_COMMAND_RESULTS, 3, (short) 1),
                  new NewTopic(Topics.DEVICE_REGISTRY, 1, (short) 1)
                      .configs(Map.of("cleanup.policy", "compact"))))
          .all()
          .get();
    }
    int registered =
        new CommandLine(new Main())
            .execute(
                "register",
                "--kafka",
                bootstrap,
                "--count",
                "2",
                "--imei-base",
                String.valueOf(IMEI_BASE));
    assertEquals(0, registered);

    registry = new DeviceRegistry();
    loader = new RegistryLoader(bootstrap, registry);
    loader.start(Duration.ofSeconds(60));
    assertEquals(2, registry.size());
    sink = new KafkaRecordSink(bootstrap, "gateway-test");
    commandLoader = new CommandLoader(bootstrap, COMMANDS);
    commandLoader.start(Duration.ofSeconds(60));
    sink.warmUp(
        Duration.ofSeconds(30),
        Topics.RAW_PACKETS,
        Topics.TELEMETRY_DECODED,
        Topics.RAW_UNDECODED,
        Topics.DEVICE_COMMAND_RESULTS);
    server =
        new GatewayServer(
            registry,
            sink,
            Teltonika.messages(),
            STATS,
            GatewayServer.DEFAULT_IDLE,
            COMMANDS,
            LogSink.NONE);
    port = server.bind(new TeltonikaSpec(), "127.0.0.1", 0);
  }

  @AfterAll
  static void stop() throws Exception {
    server.shutdown(Duration.ofSeconds(5));
    sink.close();
    commandLoader.close();
    loader.close();
  }

  /** ADR-0015: device.commands → gateway → SENT (Kafka) → Codec 12 → хариу → RESPONDED. */
  @Test
  void commandFromKafkaReachesTheDeviceAndItsReplyIsRecorded() throws Exception {
    String imei = Main.imei(IMEI_BASE, 1);
    Instant now = Instant.now();
    DeviceCommand command =
        DeviceCommand.newBuilder()
            .setCommandId(UUID.randomUUID().toString())
            .setDeviceIdentifier(imei)
            .setProtocol("teltonika")
            .setType("custom")
            .setText("getgps")
            .setCreatedAt(
                com.google.protobuf.Timestamp.newBuilder().setSeconds(now.getEpochSecond()))
            .setExpiresAt(
                com.google.protobuf.Timestamp.newBuilder()
                    .setSeconds(now.plus(Duration.ofHours(1)).getEpochSecond()))
            .build();
    Properties props = new Properties();
    props.put(ProducerConfig.BOOTSTRAP_SERVERS_CONFIG, KAFKA.getBootstrapServers());
    props.put(ProducerConfig.ACKS_CONFIG, "all");
    try (KafkaProducer<String, byte[]> producer =
        new KafkaProducer<>(props, new StringSerializer(), new ByteArraySerializer())) {
      producer
          .send(new ProducerRecord<>(Topics.DEVICE_COMMANDS, imei, command.toByteArray()))
          .get();
    }
    long deadline = System.nanoTime() + Duration.ofSeconds(30).toNanos();
    while (COMMANDS.size() == 0 && System.nanoTime() < deadline) {
      Thread.sleep(100);
    }
    assertEquals(1, COMMANDS.size(), "gateway командыг Kafka-аас уншсан");

    String reply = "GPS:1 Sat:9 Lat:47.918 Long:106.917";
    try (Socket socket = new Socket(InetAddress.getLoopbackAddress(), port)) {
      socket.setSoTimeout(10_000);
      OutputStream out = socket.getOutputStream();
      DataInputStream in = new DataInputStream(socket.getInputStream());
      out.write(Teltonika.login(imei));
      assertEquals(1, in.readUnsignedByte());
      assertEquals(0, in.readInt(), "Codec 12 preamble");
      byte[] data = new byte[in.readInt()];
      in.readFully(data);
      in.readInt(); // CRC
      assertEquals(0x0C, data[0]);
      assertEquals(
          "getgps",
          new String(data, 7, data.length - 8, java.nio.charset.StandardCharsets.US_ASCII));
      out.write(CommandDeliveryTest.codec12Response(reply));
      out.flush();

      List<DeviceCommandResult> results = new ArrayList<>();
      for (ConsumerRecord<String, byte[]> r : readAll(Topics.DEVICE_COMMAND_RESULTS, 2)) {
        results.add(DeviceCommandResult.parseFrom(r.value()));
      }
      assertEquals(CommandResultStatus.COMMAND_RESULT_STATUS_SENT, results.get(0).getStatus());
      assertEquals(CommandResultStatus.COMMAND_RESULT_STATUS_RESPONDED, results.get(1).getStatus());
      assertEquals(command.getCommandId(), results.get(1).getCommandId());
      assertEquals(reply, results.get(1).getResponse());
    }
  }

  @Test
  void packetIsInKafkaBeforeTheDeviceGetsItsAck() throws Exception {
    String imei = Main.imei(IMEI_BASE, 0);
    byte[] frame = Teltonika.vectors().get(1);
    int count = Teltonika.recordCount(frame);
    try (Socket socket = new Socket(InetAddress.getLoopbackAddress(), port)) {
      socket.setSoTimeout(10_000);
      OutputStream out = socket.getOutputStream();
      DataInputStream in = new DataInputStream(socket.getInputStream());
      out.write(Teltonika.login(imei));
      assertEquals(1, in.readUnsignedByte());
      out.write(frame);
      assertEquals(count, in.readInt(), "ACK = бичлэгийн тоо");
    }

    // ACK ирсэн тул бичлэгүүд Kafka-д acks=all-аар аль хэдийн байх ёстой.
    List<ConsumerRecord<String, byte[]>> raw = readAll(Topics.RAW_PACKETS, 1);
    List<ConsumerRecord<String, byte[]>> records = readAll(Topics.TELEMETRY_DECODED, count);
    RawPacket packet = RawPacket.parseFrom(raw.get(0).value());
    assertEquals(imei, packet.getDeviceIdentifier());
    assertArrayEquals(frame, packet.getPayload().toByteArray());
    String unit = packet.getUnitId();
    assertEquals(unit, raw.get(0).key());
    for (ConsumerRecord<String, byte[]> record : records) {
      assertEquals(unit, record.key());
      assertEquals(packet.getPacketId(), TelemetryRecord.parseFrom(record.value()).getPacketId());
    }
  }

  @Test
  void unknownDeviceGoesToUndecoded() throws Exception {
    String unknown = Main.imei(IMEI_BASE + 1000, 0);
    try (Socket socket = new Socket(InetAddress.getLoopbackAddress(), port)) {
      socket.setSoTimeout(10_000);
      socket.getOutputStream().write(Teltonika.login(unknown));
      assertEquals(0, new DataInputStream(socket.getInputStream()).readUnsignedByte());
    }
    List<ConsumerRecord<String, byte[]>> undecoded = readAll(Topics.RAW_UNDECODED, 1);
    assertTrue(
        undecoded.stream()
            .anyMatch(r -> {
              try {
                UndecodedPacket p = UndecodedPacket.parseFrom(r.value());
                return r.key().equals(unknown)
                    && p.getReason() == UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE;
              } catch (Exception e) {
                return false;
              }
            }));
  }

  private static List<ConsumerRecord<String, byte[]>> readAll(String topic, int atLeast) {
    Properties props = new Properties();
    props.put(ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG, KAFKA.getBootstrapServers());
    props.put(ConsumerConfig.GROUP_ID_CONFIG, "test-" + UUID.randomUUID());
    props.put(ConsumerConfig.AUTO_OFFSET_RESET_CONFIG, "earliest");
    List<ConsumerRecord<String, byte[]>> out = new ArrayList<>();
    try (KafkaConsumer<String, byte[]> consumer =
        new KafkaConsumer<>(props, new StringDeserializer(), new ByteArrayDeserializer())) {
      consumer.subscribe(List.of(topic));
      long deadline = System.nanoTime() + Duration.ofSeconds(30).toNanos();
      while (out.size() < atLeast && System.nanoTime() < deadline) {
        consumer.poll(Duration.ofMillis(500)).forEach(out::add);
      }
    }
    assertTrue(out.size() >= atLeast, topic + ": " + out.size() + " < " + atLeast);
    return out;
  }
}
