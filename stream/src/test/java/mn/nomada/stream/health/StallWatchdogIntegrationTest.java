package mn.nomada.stream.health;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.TimeUnit;
import org.apache.kafka.clients.admin.Admin;
import org.apache.kafka.clients.admin.AdminClientConfig;
import org.apache.kafka.clients.admin.NewTopic;
import org.apache.kafka.clients.admin.RecordsToDelete;
import org.apache.kafka.clients.consumer.OffsetAndMetadata;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.ProducerConfig;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.StringSerializer;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.kafka.KafkaContainer;

/** Жинхэнэ Kafka-тай: lag-тай, урагшлахгүй group-ийг илрүүлнэ; гүйцсэн group-ийг үгүй. */
@Testcontainers(disabledWithoutDocker = true)
class StallWatchdogIntegrationTest {

  @Container static final KafkaContainer KAFKA = new KafkaContainer("apache/kafka:4.2.0");

  private static final String TOPIC = "watchdog.in";
  private static final TopicPartition P0 = new TopicPartition(TOPIC, 0);
  private static final TopicPartition EXPIRED = new TopicPartition("watchdog.expired", 0);

  @BeforeAll
  static void setUp() throws Exception {
    try (Admin admin = admin()) {
      admin.createTopics(List.of(new NewTopic(TOPIC, 1, (short) 1))).all().get();
      admin.createTopics(List.of(new NewTopic(EXPIRED.topic(), 1, (short) 1))).all().get();
    }
    try (KafkaProducer<String, String> p =
        new KafkaProducer<>(
            Map.<String, Object>of(
                ProducerConfig.BOOTSTRAP_SERVERS_CONFIG, KAFKA.getBootstrapServers(),
                ProducerConfig.KEY_SERIALIZER_CLASS_CONFIG, StringSerializer.class,
                ProducerConfig.VALUE_SERIALIZER_CLASS_CONFIG, StringSerializer.class))) {
      for (int i = 0; i < 10; i++) {
        p.send(new ProducerRecord<>(TOPIC, 0, "k", "v" + i)).get();
        p.send(new ProducerRecord<>(EXPIRED.topic(), 0, "k", "v" + i)).get();
      }
    }
    try (Admin admin = admin()) {
      admin.alterConsumerGroupOffsets("stuck", Map.of(P0, new OffsetAndMetadata(4))).all().get();
      admin.alterConsumerGroupOffsets("idle", Map.of(P0, new OffsetAndMetadata(10))).all().get();
    }
  }

  private static Admin admin() {
    return Admin.create(
        Map.of(AdminClientConfig.BOOTSTRAP_SERVERS_CONFIG, KAFKA.getBootstrapServers()));
  }

  @Test
  void laggingGroupWithoutProgressFires() throws Exception {
    BlockingQueue<String> fired = new ArrayBlockingQueue<>(4);
    try (StallWatchdog w =
        new StallWatchdog(
            KAFKA.getBootstrapServers(), "stuck", Duration.ofSeconds(2), () -> 0L, fired::add)) {
      w.start(Duration.ofMillis(300));
      String reason = fired.poll(30, TimeUnit.SECONDS);
      assertNotNull(reason, "гацалт илрээгүй");
      assertTrue(reason.contains("watchdog.in-0") && reason.contains("committed=4 end=10"), reason);
      assertNull(fired.poll(1, TimeUnit.SECONDS), "нэг л удаа дуудна");
    }
  }

  @Test
  void consumerLagGaugePerGroupAndNaNForUnreadable() {
    SimpleMeterRegistry registry = new SimpleMeterRegistry();
    try (ConsumerLag lag =
        new ConsumerLag(KAFKA.getBootstrapServers(), List.of("stuck", "idle"), registry)) {
      assertTrue(Double.isNaN(gauge(registry, "stuck")), "эхлэхээс өмнө мэдэгдэхгүй");
      lag.tick();
      assertEquals(6.0, gauge(registry, "stuck"));
      assertEquals(0.0, gauge(registry, "idle"));
    }
  }

  private static double gauge(SimpleMeterRegistry registry, String group) {
    return registry.get("stream.consumer.lag").tag("group", group).gauge().value();
  }

  @Test
  void expiredRecordsAreNotLag() throws Exception {
    try (Admin admin = admin()) {
      admin
          .alterConsumerGroupOffsets("expired", Map.of(EXPIRED, new OffsetAndMetadata(4)))
          .all()
          .get();
      admin.deleteRecords(Map.of(EXPIRED, RecordsToDelete.beforeOffset(10))).all().get();
      var o = GroupOffsets.read(admin, "expired", Duration.ofSeconds(10)).get(EXPIRED);
      assertEquals(new StallDetector.Offsets(4, 10, 10), o);
      assertEquals(0, new StallDetector.Offsets(4, 10, 10).lag());
    }
  }

  @Test
  void caughtUpGroupDoesNotFire() throws Exception {
    BlockingQueue<String> fired = new ArrayBlockingQueue<>(4);
    try (StallWatchdog w =
        new StallWatchdog(
            KAFKA.getBootstrapServers(), "idle", Duration.ofSeconds(2), () -> 0L, fired::add)) {
      w.start(Duration.ofMillis(300));
      assertNull(fired.poll(5, TimeUnit.SECONDS), "гүйцсэн group гацаагүй");
    }
  }
}
