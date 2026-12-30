package mn.nomada.gateway.kafka;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.atomic.AtomicInteger;
import org.apache.kafka.clients.producer.MockProducer;
import org.apache.kafka.common.Metric;
import org.apache.kafka.common.MetricName;
import org.apache.kafka.common.PartitionInfo;
import org.apache.kafka.common.errors.TimeoutException;
import org.apache.kafka.common.serialization.ByteArraySerializer;
import org.apache.kafka.common.serialization.StringSerializer;
import org.junit.jupiter.api.Test;

/** Дүрэм №2-ийн Kafka тал. Жинхэнэ брокертэйг {@code KafkaEndToEndTest} шалгана. */
class KafkaRecordSinkTest {

  /** {@code failures} удаа metadata өгөхгүй. */
  private static final class Broker extends MockProducer<String, byte[]> {
    final AtomicInteger failures;
    final AtomicInteger asked = new AtomicInteger();

    Broker(int failures) {
      super(false, null, new StringSerializer(), new ByteArraySerializer());
      this.failures = new AtomicInteger(failures);
    }

    @Override
    public List<PartitionInfo> partitionsFor(String topic) {
      asked.incrementAndGet();
      if (failures.getAndDecrement() > 0) {
        throw new TimeoutException("metadata");
      }
      return List.of();
    }
  }

  private final Broker broker = new Broker(0);
  private final KafkaRecordSink sink = new KafkaRecordSink(broker);

  /** Эдгээрийг сулруулбал төхөөрөмжид «хүлээн авлаа» гэсэн өгөгдөл алдагдаж болно. */
  @Test
  void producerNeverConfirmsBeforeAllReplicas() {
    var config = KafkaRecordSink.config("kafka:9092", "gateway-1");
    assertEquals("all", config.get("acks"));
    assertEquals("true", config.get("enable.idempotence"));
    assertEquals("kafka:9092", config.get("bootstrap.servers"));
    // Гадагш дуудлага timeout-той; event loop-ийг удаан барихгүй.
    assertEquals("120000", config.get("delivery.timeout.ms"));
    assertEquals("1000", config.get("max.block.ms"));
  }

  @Test
  void futureCompletesOnlyWhenBrokerConfirms() {
    CompletableFuture<Void> ok = sink.send("raw.packets", "unit", new byte[] {1, 2});
    assertFalse(ok.isDone());
    assertEquals("raw.packets", broker.history().get(0).topic());
    assertEquals("unit", broker.history().get(0).key());
    assertArrayEquals(new byte[] {1, 2}, broker.history().get(0).value());
    broker.completeNext();
    assertTrue(ok.isDone());
    ok.join();

    CompletableFuture<Void> failed = sink.send("raw.packets", "unit", new byte[] {3});
    broker.errorNext(new TimeoutException("брокер хариу өгөхгүй"));
    CompletionException error = assertThrows(CompletionException.class, failed::join);
    assertTrue(error.getCause() instanceof TimeoutException);
  }

  @Test
  void warmUpRetriesUntilDeadline() {
    Broker slow = new Broker(3);
    new KafkaRecordSink(slow).warmUp(Duration.ofMinutes(1), "a", "b");
    assertEquals(5, slow.asked.get());

    Broker dead = new Broker(Integer.MAX_VALUE);
    KafkaRecordSink never = new KafkaRecordSink(dead);
    assertThrows(TimeoutException.class, () -> never.warmUp(Duration.ZERO, "a"));
  }

  private static Metric metric(MetricName name, Object value) {
    return new Metric() {
      @Override
      public MetricName metricName() {
        return name;
      }

      @Override
      public Object metricValue() {
        return value;
      }
    };
  }

  @Test
  void latencySummaryReadsProducerMetrics() {
    for (Map.Entry<String, Object> e :
        Map.<String, Object>of("request-latency-avg", 4.25, "request-latency-max", 12.0)
            .entrySet()) {
      MetricName name = new MetricName(e.getKey(), "producer-metrics", "", Map.of());
      broker.setMockMetrics(name, metric(name, e.getValue()));
    }
    // Өөр бүлгийн ижил нэр, тоо биш утга хамаарахгүй.
    MetricName other =
        new MetricName("record-queue-time-avg", "producer-topic-metrics", "", Map.of());
    broker.setMockMetrics(other, metric(other, 99.0));
    MetricName text = new MetricName("record-queue-time-max", "producer-metrics", "", Map.of());
    broker.setMockMetrics(text, metric(text, "тоо биш"));
    assertEquals("kafka_мс request avg=4.3 max=12.0 queue avg=NaN max=NaN", sink.latencySummary());
  }

  @Test
  void bindsMetricsAndCloses() throws Exception {
    MetricName version = new MetricName("version", "app-info", "", Map.of());
    broker.setMockMetrics(version, metric(version, "4.2.0"));
    MetricName name = new MetricName("record-send-total", "producer-metrics", "", Map.of());
    broker.setMockMetrics(name, metric(name, 7.0));
    SimpleMeterRegistry registry = new SimpleMeterRegistry();
    try (AutoCloseable binder = sink.bindTo(registry)) {
      assertNotNull(binder);
      assertFalse(registry.getMeters().isEmpty());
    }
    sink.close();
    assertTrue(broker.closed());
  }
}
