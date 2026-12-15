package mn.nomada.stream.dlq;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import mn.nomada.stream.Topics;
import org.apache.kafka.clients.admin.Admin;
import org.apache.kafka.clients.admin.AdminClientConfig;
import org.apache.kafka.clients.admin.NewTopic;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.kafka.KafkaContainer;

/**
 * Жинхэнэ Kafka-тай: dry-run юу ч бичихгүй; --execute нь шүүлтүүрт таарсныг эх topic руу буцаана.
 */
@Testcontainers(disabledWithoutDocker = true)
class DlqReplayIntegrationTest {

  @Container static final KafkaContainer KAFKA = new KafkaContainer("apache/kafka:4.2.0");

  @BeforeAll
  static void topics() throws Exception {
    try (Admin admin =
        Admin.create(
            Map.of(AdminClientConfig.BOOTSTRAP_SERVERS_CONFIG, KAFKA.getBootstrapServers()))) {
      admin
          .createTopics(
              List.of(
                  new NewTopic(Topics.STREAM_DLQ, 4, (short) 1),
                  new NewTopic(Topics.TELEMETRY_DECODED, 2, (short) 1),
                  new NewTopic(Topics.TELEMETRY_CLEAN, 2, (short) 1)))
          .all()
          .get();
    }
    List<ProducerRecord<String, byte[]>> dead = new ArrayList<>();
    for (int i = 0; i < 2; i++) {
      dead.add(
          new ProducerRecord<>(
              Topics.STREAM_DLQ,
              null,
              "unit-" + i,
              new byte[] {(byte) i, 9},
              Dlq.headers(
                  Dlq.Stage.DEDUPE,
                  Dlq.Reason.PROTOBUF,
                  "bad",
                  Topics.TELEMETRY_DECODED,
                  0,
                  i,
                  1000)));
    }
    dead.add(
        new ProducerRecord<>(
            Topics.STREAM_DLQ,
            null,
            "unit-ch",
            new byte[] {7},
            Dlq.headers(
                Dlq.Stage.CLICKHOUSE,
                Dlq.Reason.REJECTED,
                "400",
                Topics.TELEMETRY_CLEAN,
                1,
                5,
                1000)));
    try (KafkaDlqWriter writer = new KafkaDlqWriter(KAFKA.getBootstrapServers())) {
      writer.write(dead);
    }
  }

  private static List<ConsumerRecord<String, byte[]>> readAll(String topic) {
    try (KafkaConsumer<String, byte[]> c =
        new KafkaConsumer<>(
            Map.<String, Object>of(
                ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG,
                KAFKA.getBootstrapServers(),
                ConsumerConfig.GROUP_ID_CONFIG,
                "t-" + System.nanoTime(),
                ConsumerConfig.AUTO_OFFSET_RESET_CONFIG,
                "earliest"),
            new StringDeserializer(),
            new ByteArrayDeserializer())) {
      c.subscribe(List.of(topic));
      List<ConsumerRecord<String, byte[]>> out = new ArrayList<>();
      long deadline = System.nanoTime() + Duration.ofSeconds(8).toNanos();
      while (System.nanoTime() < deadline) {
        c.poll(Duration.ofMillis(300)).forEach(out::add);
      }
      return out;
    }
  }

  private static DlqReplayCommand command() {
    DlqReplayCommand cmd = new DlqReplayCommand();
    cmd.bootstrap = KAFKA.getBootstrapServers();
    return cmd;
  }

  @Test
  void dryRunThenExecuteReplaysOnlyMatchingRecords() throws Exception {
    assertEquals(0, command().call());
    assertTrue(readAll(Topics.TELEMETRY_DECODED).isEmpty(), "dry-run юу ч бичихгүй");

    DlqReplayCommand cmd = command();
    cmd.stage = "dedupe";
    cmd.execute = true;
    assertEquals(0, cmd.call());

    List<ConsumerRecord<String, byte[]>> replayed = readAll(Topics.TELEMETRY_DECODED);
    assertEquals(2, replayed.size());
    for (ConsumerRecord<String, byte[]> r : replayed) {
      int i = Integer.parseInt(r.key().substring("unit-".length()));
      assertArrayEquals(new byte[] {(byte) i, 9}, r.value());
      assertTrue(
          String.valueOf(DlqReplay.header(r.headers(), DlqReplay.REPLAYED_FROM))
              .startsWith("stream.dlq/"));
    }
    assertTrue(
        readAll(Topics.TELEMETRY_CLEAN).isEmpty(), "--stage dedupe: clickhouse-ийнхийг үгүй");

    DlqReplayCommand tooMany = command();
    tooMany.stage = "dedupe";
    tooMany.limit = 1;
    tooMany.execute = true;
    assertEquals(2, tooMany.call(), "таарсан > limit бол хэсэгчлэн бичихгүй");
    assertEquals(2, readAll(Topics.TELEMETRY_DECODED).size());

    DlqReplayCommand exact = command();
    exact.stage = "clickhouse";
    exact.limit = 1;
    exact.execute = true;
    assertEquals(0, exact.call(), "таарсан == limit бол бичнэ");
    assertEquals(1, readAll(Topics.TELEMETRY_CLEAN).size());
  }
}
