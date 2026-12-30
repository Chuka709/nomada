package mn.nomada.gateway.kafka;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.binder.kafka.KafkaClientMetrics;
import java.time.Duration;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.CompletableFuture;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.Producer;
import org.apache.kafka.clients.producer.ProducerConfig;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.Metric;
import org.apache.kafka.common.MetricName;
import org.apache.kafka.common.serialization.ByteArraySerializer;
import org.apache.kafka.common.serialization.StringSerializer;

/** Producer-ийн тохиргоо docs/15 «Kafka»: acks=all, idempotent, lz4, linger 5 мс. */
public final class KafkaRecordSink implements RecordSink {

  private final Producer<String, byte[]> producer;

  public KafkaRecordSink(String bootstrapServers, String clientId) {
    this(
        new KafkaProducer<>(
            config(bootstrapServers, clientId), new StringSerializer(), new ByteArraySerializer()));
  }

  KafkaRecordSink(Producer<String, byte[]> producer) {
    this.producer = producer;
  }

  static Properties config(String bootstrapServers, String clientId) {
    Properties props = new Properties();
    props.put(ProducerConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrapServers);
    props.put(ProducerConfig.CLIENT_ID_CONFIG, clientId);
    // Дүрэм №2: ACK-ийг зөвхөн acks=all-ийн дараа. Өөрчлөхгүй.
    props.put(ProducerConfig.ACKS_CONFIG, "all");
    props.put(ProducerConfig.ENABLE_IDEMPOTENCE_CONFIG, "true");
    props.put(ProducerConfig.LINGER_MS_CONFIG, "5");
    props.put(ProducerConfig.BATCH_SIZE_CONFIG, String.valueOf(128 * 1024));
    props.put(ProducerConfig.COMPRESSION_TYPE_CONFIG, "lz4");
    // Гадагш дуудлага бүр timeout-той: хэтэрвэл future алдаа → ACK өгөхгүй, төхөөрөмж дахин
    // илгээнэ.
    props.put(ProducerConfig.DELIVERY_TIMEOUT_MS_CONFIG, "120000");
    props.put(ProducerConfig.REQUEST_TIMEOUT_MS_CONFIG, "30000");
    // send() event loop дээр дуудагдана: metadata/буфер хүлээлтийг богино байлгана.
    props.put(ProducerConfig.MAX_BLOCK_MS_CONFIG, "1000");
    // 100k төхөөрөмж × нэг хүлээгдэж буй пакет (~1–2 KB) багтана.
    props.put(ProducerConfig.BUFFER_MEMORY_CONFIG, String.valueOf(256L * 1024 * 1024));
    return props;
  }

  /** Metadata-г урьдчилан татаж, анхны send() event loop-ийг блоклохоос сэргийлнэ. */
  public void warmUp(Duration timeout, String... topics) {
    long deadline = System.nanoTime() + timeout.toNanos();
    for (String topic : topics) {
      while (true) {
        try {
          producer.partitionsFor(topic); // оролдлого бүр max.block.ms (1 с) хүртэл
          break;
        } catch (org.apache.kafka.common.errors.TimeoutException e) {
          if (System.nanoTime() - deadline > 0) {
            throw e;
          }
        }
      }
    }
  }

  @Override
  public CompletableFuture<Void> send(String topic, String key, byte[] value) {
    CompletableFuture<Void> result = new CompletableFuture<>();
    producer.send(
        new ProducerRecord<>(topic, key, value),
        (metadata, error) -> {
          if (error != null) {
            result.completeExceptionally(error);
          } else {
            result.complete(null);
          }
        });
    return result;
  }

  /**
   * Producer-ийн хоцрогдол (мс): брокерын хариу (request-latency) ба batch-д хүлээсэн
   * (record-queue-time). ACK-ийн хоцрогдлыг gateway эсвэл Kafka-аас болсныг ялгахад.
   */
  public String latencySummary() {
    return String.format(
        Locale.ROOT,
        "kafka_мс request avg=%.1f max=%.1f queue avg=%.1f max=%.1f",
        metric("request-latency-avg"),
        metric("request-latency-max"),
        metric("record-queue-time-avg"),
        metric("record-queue-time-max"));
  }

  private double metric(String name) {
    for (Map.Entry<MetricName, ? extends Metric> e : producer.metrics().entrySet()) {
      if (e.getKey().group().equals("producer-metrics") && e.getKey().name().equals(name)) {
        return e.getValue().metricValue() instanceof Number n ? n.doubleValue() : Double.NaN;
      }
    }
    return Double.NaN;
  }

  /**
   * Producer-ийн бүх метрик ({@code kafka_producer_*}: request-latency, record-queue-time,
   * batch-size, compression-rate, record-retry г.м.) Prometheus-д. Producer-ийг хаахаас өмнө
   * буцаасан binder-ийг хаана.
   */
  public AutoCloseable bindTo(MeterRegistry registry) {
    KafkaClientMetrics metrics = new KafkaClientMetrics(producer);
    metrics.bindTo(registry);
    return metrics;
  }

  @Override
  public void close() {
    producer.close(Duration.ofSeconds(30));
  }
}
