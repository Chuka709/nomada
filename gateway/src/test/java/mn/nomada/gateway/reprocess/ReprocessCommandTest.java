package mn.nomada.gateway.reprocess;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.google.protobuf.ByteString;
import com.google.protobuf.Timestamp;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import mn.nomada.gateway.Main;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.kafka.KafkaRecordSink;
import mn.nomada.schemas.device.v1.DeviceRegistryEntry;
import mn.nomada.schemas.telemetry.v1.RawPacket;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.schemas.telemetry.v1.UndecodedPacket;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.apache.kafka.clients.admin.Admin;
import org.apache.kafka.clients.admin.NewTopic;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.junit.jupiter.api.Test;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.kafka.KafkaContainer;
import picocli.CommandLine;

/** Бодит Kafka: dry-run юу ч бичихгүй; --execute нөхөж тэмдэглэнэ; дахин ажиллуулахад алгасна. */
@Testcontainers(disabledWithoutDocker = true)
class ReprocessCommandTest {

  @Container static final KafkaContainer KAFKA = new KafkaContainer("apache/kafka:4.2.0");

  private static final String TENANT = "00000000-0000-7000-8000-000000000001";
  private static final String OLD_UNIT = "00000000-0000-7000-8000-0000000000aa";
  private static final String NEW_UNIT = "00000000-0000-7000-8000-0000000000bb";
  private static final String IMEI = "356307042441013";
  private static final String GOOD =
      "#D#090914;073235;5355.09260;N;02732.40990;E;0;0;300;7;1;0;0;;NA;NA";

  private record Run(int code, String out) {}

  private static Run run(String... args) {
    List<String> all =
        new ArrayList<>(List.of("reprocess", "--kafka", KAFKA.getBootstrapServers()));
    all.addAll(List.of(args));
    StringWriter out = new StringWriter();
    int code =
        new CommandLine(new Main())
            .setOut(new PrintWriter(out, true))
            .execute(all.toArray(String[]::new));
    return new Run(code, out.toString());
  }

  private static UndecodedPacket packet(String tenant, String line) {
    return UndecodedPacket.newBuilder()
        .setRaw(
            RawPacket.newBuilder()
                .setPacketId(UUID.randomUUID().toString())
                .setDeviceIdentifier(IMEI)
                .setTenantId(tenant)
                .setUnitId(OLD_UNIT)
                .setProtocol("wialon")
                .setPayload(ByteString.copyFrom(line, StandardCharsets.UTF_8))
                .setReceivedAt(Timestamp.newBuilder().setSeconds(1_797_000_000)))
        .setReason(UndecodedReason.UNDECODED_REASON_PARSE_ERROR)
        .setDecoderVersion("traccar-old")
        .build();
  }

  private static List<byte[]> read(String topic) {
    List<byte[]> out = new ArrayList<>();
    try (KafkaConsumer<String, byte[]> consumer =
        new KafkaConsumer<>(
            Map.<String, Object>of("bootstrap.servers", KAFKA.getBootstrapServers()),
            new StringDeserializer(),
            new ByteArrayDeserializer())) {
      TopicPartition tp = new TopicPartition(topic, 0);
      long end = consumer.endOffsets(List.of(tp)).getOrDefault(tp, 0L);
      consumer.assign(List.of(tp));
      consumer.seek(tp, 0);
      long deadline = System.nanoTime() + Duration.ofSeconds(20).toNanos();
      while (consumer.position(tp) < end && System.nanoTime() < deadline) {
        consumer.poll(Duration.ofMillis(200)).forEach(r -> out.add(r.value()));
      }
    }
    return out;
  }

  @Test
  void repairsOnceAndKeepsTheRest() throws Exception {
    try (Admin admin = Admin.create(Map.of("bootstrap.servers", KAFKA.getBootstrapServers()))) {
      admin
          .createTopics(
              List.of(
                      Topics.RAW_PACKETS,
                      Topics.TELEMETRY_DECODED,
                      Topics.RAW_UNDECODED,
                      Topics.DEVICE_REGISTRY)
                  .stream()
                  .map(t -> new NewTopic(t, 1, (short) 1))
                  .toList())
          .all()
          .get();
    }
    UndecodedPacket good = packet(TENANT, GOOD);
    UndecodedPacket broken = packet(TENANT, "#D#эвдэрсэн;бүтэц");
    // Хоёр бичлэгийн нэг нь анх орсон; нөгөө нь одоо ч задрахгүй — дахин бичих зүйлгүй.
    UndecodedPacket same =
        packet(TENANT, "#B#" + GOOD.substring(3) + "|эвдэрсэн").toBuilder()
            .setDetail("1/2 бичлэг задарсангүй")
            .build();
    UndecodedPacket deleted = packet("00000000-0000-7000-8000-0000000000dd", GOOD);
    try (KafkaRecordSink sink = new KafkaRecordSink(KAFKA.getBootstrapServers(), "test")) {
      sink.warmUp(Duration.ofSeconds(30), Topics.RAW_UNDECODED, Topics.DEVICE_REGISTRY);
      // Төхөөрөмж нь дараа өөр машинд шилжсэн.
      sink.send(
              Topics.DEVICE_REGISTRY,
              IMEI,
              DeviceRegistryEntry.newBuilder()
                  .setDeviceIdentifier(IMEI)
                  .setTenantId(TENANT)
                  .setUnitId(NEW_UNIT)
                  .setProtocol("wialon")
                  .setActive(true)
                  .setVersion(1)
                  .build()
                  .toByteArray())
          .get();
      for (UndecodedPacket p : List.of(good, broken, same, deleted)) {
        sink.send(Topics.RAW_UNDECODED, IMEI, p.toByteArray()).get();
      }
    }

    Run dry = run();
    assertEquals(0, dry.code(), dry.out());
    assertTrue(
        dry.out().contains("3 пакет, бүрэн задарсан 1, хэсэгчлэн 0, задраагүй 2"), dry.out());
    assertTrue(dry.out().contains("1 — байгууллага нь бүртгэлд алга"), dry.out());
    assertTrue(read(Topics.TELEMETRY_DECODED).isEmpty());
    assertEquals(4, read(Topics.RAW_UNDECODED).size());

    assertEquals(2, run("--limit", "1", "--execute").code(), "хэтэрвэл юу ч бичихгүй");
    assertTrue(read(Topics.TELEMETRY_DECODED).isEmpty());

    Run done = run("--execute");
    assertEquals(0, done.code(), done.out());
    List<byte[]> records = read(Topics.TELEMETRY_DECODED);
    assertEquals(1, records.size());
    TelemetryRecord record = TelemetryRecord.parseFrom(records.get(0));
    assertEquals(OLD_UNIT, record.getUnitId(), "пакет ирэх үеийн машин");
    assertEquals(good.getRaw().getPacketId(), record.getPacketId());
    assertEquals(good.getRaw(), RawPacket.parseFrom(read(Topics.RAW_PACKETS).get(0)));
    List<byte[]> undecoded = read(Topics.RAW_UNDECODED);
    assertEquals(5, undecoded.size());
    UndecodedPacket mark = UndecodedPacket.parseFrom(undecoded.get(4));
    assertTrue(mark.hasResolvedAt());
    assertEquals(good, mark.toBuilder().clearResolvedAt().build(), "бусад талбар хэвээр");

    Run again = run("--execute");
    assertFalse(again.out().contains("бүрэн задарсан 1"), again.out());
    assertEquals(1, read(Topics.TELEMETRY_DECODED).size(), "давтан ажиллуулахад дахин бичихгүй");
  }
}
