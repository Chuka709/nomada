package mn.nomada.stream.relay;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.CompletableFuture;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.ProducerConfig;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.header.internals.RecordHeaders;
import org.apache.kafka.common.serialization.ByteArraySerializer;
import org.apache.kafka.common.serialization.StringSerializer;

/**
 * Outbox-ийн мөр → Kafka. Idempotent producer, {@code acks=all}: нэг partition-д дараалал
 * хадгалагдана, давтан илгээлт давхардуулахгүй. Хугацаа бүр хязгаартай (CLAUDE.md «Гадагш дуудлага
 * бүр timeout-той»).
 */
final class KafkaPublisher implements OutboxRelay.Publisher, AutoCloseable {

  private final KafkaProducer<String, byte[]> producer;

  KafkaPublisher(String bootstrap) {
    Properties p = new Properties();
    p.put(ProducerConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrap);
    p.put(ProducerConfig.CLIENT_ID_CONFIG, "nomada-outbox-relay");
    p.put(ProducerConfig.ACKS_CONFIG, "all");
    p.put(ProducerConfig.ENABLE_IDEMPOTENCE_CONFIG, "true");
    p.put(ProducerConfig.MAX_IN_FLIGHT_REQUESTS_PER_CONNECTION, "5");
    p.put(ProducerConfig.LINGER_MS_CONFIG, "5");
    p.put(ProducerConfig.COMPRESSION_TYPE_CONFIG, "lz4");
    p.put(ProducerConfig.DELIVERY_TIMEOUT_MS_CONFIG, "30000");
    p.put(ProducerConfig.REQUEST_TIMEOUT_MS_CONFIG, "15000");
    p.put(ProducerConfig.MAX_BLOCK_MS_CONFIG, "15000");
    producer = new KafkaProducer<>(p, new StringSerializer(), new ByteArraySerializer());
  }

  @Override
  public CompletableFuture<?> send(OutboxRelay.Row row) {
    RecordHeaders headers = new RecordHeaders();
    for (Map.Entry<String, String> h : row.headers().entrySet()) {
      headers.add(h.getKey(), h.getValue().getBytes(StandardCharsets.UTF_8));
    }
    CompletableFuture<Void> done = new CompletableFuture<>();
    // Үр дүнг callback-аар (done) авна; буцаах Future нь ижил үр дүнтэй.
    var unused =
        producer.send(
            new ProducerRecord<>(row.topic(), null, row.key(), row.payload(), headers),
            (metadata, error) -> {
              if (error != null) {
                done.completeExceptionally(error);
              } else {
                done.complete(null);
              }
            });
    return done;
  }

  @Override
  public void flush() {
    producer.flush();
  }

  @Override
  public void close() {
    producer.close(Duration.ofSeconds(10));
  }
}
