package mn.nomada.gateway.reprocess;

import com.google.protobuf.InvalidProtocolBufferException;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import mn.nomada.gateway.Topics;
import mn.nomada.schemas.telemetry.v1.UndecodedPacket;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;
import org.apache.kafka.common.serialization.StringDeserializer;

/**
 * {@code raw.undecoded}-ийн эхлэх агшны агуулга. Хэд ч дахин уншихад ижил: уншиж байх зуур
 * нэмэгдсэнийг оруулахгүй. Consumer group ашиглахгүй, offset commit хийхгүй.
 */
final class UndecodedLog implements AutoCloseable {

  private static final Duration API_TIMEOUT = Duration.ofSeconds(30);

  private final KafkaConsumer<String, byte[]> consumer;
  private final Map<TopicPartition, Long> begin;
  private final Map<TopicPartition, Long> end = new HashMap<>();
  private final Duration timeout;

  /**
   * @param timeout нэг бүтэн уншилтын дээд хугацаа
   */
  UndecodedLog(String bootstrap, Duration timeout) {
    this.timeout = timeout;
    consumer =
        new KafkaConsumer<>(
            Map.<String, Object>of(
                ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG,
                bootstrap,
                ConsumerConfig.CLIENT_ID_CONFIG,
                "gateway-reprocess",
                ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG,
                false,
                ConsumerConfig.AUTO_OFFSET_RESET_CONFIG,
                "earliest",
                ConsumerConfig.MAX_POLL_RECORDS_CONFIG,
                2000,
                ConsumerConfig.REQUEST_TIMEOUT_MS_CONFIG,
                15_000,
                ConsumerConfig.DEFAULT_API_TIMEOUT_MS_CONFIG,
                (int) API_TIMEOUT.toMillis()),
            new StringDeserializer(),
            new ByteArrayDeserializer());
    List<TopicPartition> partitions =
        consumer.partitionsFor(Topics.RAW_UNDECODED).stream()
            .map(p -> new TopicPartition(p.topic(), p.partition()))
            .toList();
    begin = consumer.beginningOffsets(partitions);
    consumer
        .endOffsets(partitions)
        .forEach((tp, e) -> {
          if (e > begin.getOrDefault(tp, e)) {
            end.put(tp, e);
          }
        });
    consumer.assign(end.keySet());
  }

  /**
   * Эхнээс нь төгсгөл хүртэл.
   *
   * @throws IllegalStateException хугацаандаа уншиж дуусаагүй
   */
  void read(Consumer<UndecodedPacket> each) {
    for (TopicPartition tp : end.keySet()) {
      consumer.seek(tp, begin.getOrDefault(tp, 0L));
    }
    long deadline = System.nanoTime() + timeout.toNanos();
    while (!caughtUp()) {
      if (System.nanoTime() - deadline > 0) {
        throw new IllegalStateException(
            "raw.undecoded-ийг " + timeout.toSeconds() + " сек-д уншиж дуусаагүй (--read-timeout)");
      }
      for (ConsumerRecord<String, byte[]> r : consumer.poll(Duration.ofMillis(500))) {
        Long stop = end.get(new TopicPartition(r.topic(), r.partition()));
        if (stop == null || r.offset() >= stop || r.value() == null) {
          continue;
        }
        UndecodedPacket packet;
        try {
          packet = UndecodedPacket.parseFrom(r.value());
        } catch (InvalidProtocolBufferException e) {
          continue; // эвдэрсэн мессежийг stream өөрийн DLQ-д хийдэг
        }
        each.accept(packet);
      }
    }
  }

  private boolean caughtUp() {
    return end.entrySet().stream().allMatch(e -> consumer.position(e.getKey()) >= e.getValue());
  }

  @Override
  public void close() {
    consumer.close();
  }
}
