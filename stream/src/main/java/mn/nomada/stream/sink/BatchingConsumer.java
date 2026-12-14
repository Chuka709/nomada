package mn.nomada.stream.sink;

import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.apache.kafka.clients.consumer.CloseOptions;
import org.apache.kafka.clients.consumer.Consumer;
import org.apache.kafka.clients.consumer.ConsumerRebalanceListener;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.consumer.OffsetAndMetadata;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.errors.WakeupException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * At-least-once багц уншигч: {@code maxBatch} мөр эсвэл {@code maxWait} хугацаагаар цуглуулж {@link
 * Handler}-т өгнө, амжилттай бол л offset-ийг commit хийнэ. Алдаа гарвал partition-уудыг түр
 * зогсоож (poll-ийг үргэлжлүүлнэ — группээс хасагдахгүй) экспоненциал backoff-оор дахин оролдоно.
 * Rebalance-д буферийг хаяна: commit хийгээгүй бичлэгийг шинэ эзэн дахин уншина (eager assignor,
 * Main).
 */
public final class BatchingConsumer implements Runnable {

  /** Багцыг боловсруулна; алдаа шидвэл бүхэлд нь дахин оролдоно (idempotent байх ёстой). */
  public interface Handler {
    void handle(List<ConsumerRecord<String, byte[]>> batch) throws Exception;
  }

  private static final Logger LOG = LoggerFactory.getLogger(BatchingConsumer.class);
  private static final Duration POLL = Duration.ofMillis(100);
  private static final long MAX_BACKOFF_MS = 30_000;

  private final String name;
  private final Consumer<String, byte[]> consumer;
  private final String topic;
  private final int maxBatch;
  private final long maxWaitNanos;
  private final Handler handler;
  private final List<ConsumerRecord<String, byte[]>> buffer = new ArrayList<>();
  private long firstNanos;
  private volatile boolean running = true;

  public BatchingConsumer(
      String name,
      Consumer<String, byte[]> consumer,
      String topic,
      int maxBatch,
      Duration maxWait,
      Handler handler) {
    this.name = name;
    this.consumer = consumer;
    this.topic = topic;
    this.maxBatch = maxBatch;
    this.maxWaitNanos = maxWait.toNanos();
    this.handler = handler;
  }

  @Override
  public void run() {
    try {
      consumer.subscribe(
          List.of(topic),
          new ConsumerRebalanceListener() {
            @Override
            public void onPartitionsRevoked(Collection<TopicPartition> partitions) {
              if (!buffer.isEmpty()) {
                LOG.info(
                    "{}: rebalance — commit хийгээгүй {} мөрийг дахин уншина", name, buffer.size());
                buffer.clear();
              }
            }

            @Override
            public void onPartitionsAssigned(Collection<TopicPartition> partitions) {
              LOG.info("{}: {} partition авлаа", name, partitions.size());
            }
          });
      while (running) {
        for (ConsumerRecord<String, byte[]> record : consumer.poll(POLL)) {
          if (buffer.isEmpty()) {
            firstNanos = System.nanoTime();
          }
          buffer.add(record);
        }
        if (!buffer.isEmpty()
            && (buffer.size() >= maxBatch || System.nanoTime() - firstNanos >= maxWaitNanos)) {
          flush();
        }
      }
    } catch (WakeupException e) {
      if (running) {
        throw e;
      }
    } finally {
      consumer.close(CloseOptions.timeout(Duration.ofSeconds(10)));
    }
  }

  private void flush() {
    long backoff = 200;
    while (running && !buffer.isEmpty()) {
      try {
        handler.handle(List.copyOf(buffer));
        consumer.commitSync(offsets(buffer), Duration.ofSeconds(30));
        buffer.clear();
        consumer.resume(consumer.paused());
        return;
      } catch (WakeupException e) {
        throw e;
      } catch (Exception e) {
        LOG.warn(
            "{}: {} мөрийн багц амжилтгүй, {} мс-ийн дараа дахин: {}",
            name,
            buffer.size(),
            backoff,
            e.toString());
        consumer.pause(consumer.assignment());
        long until = System.currentTimeMillis() + backoff;
        // poll-ийг үргэлжлүүлнэ (max.poll.interval); rebalance болвол буфер хоосорно.
        while (running && !buffer.isEmpty() && System.currentTimeMillis() < until) {
          consumer.poll(POLL);
        }
        backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
      }
    }
  }

  private static Map<TopicPartition, OffsetAndMetadata> offsets(
      List<ConsumerRecord<String, byte[]>> batch) {
    Map<TopicPartition, OffsetAndMetadata> offsets = new HashMap<>();
    for (ConsumerRecord<String, byte[]> record : batch) {
      offsets.merge(
          new TopicPartition(record.topic(), record.partition()),
          new OffsetAndMetadata(record.offset() + 1),
          (a, b) -> a.offset() >= b.offset() ? a : b);
    }
    return offsets;
  }

  public String name() {
    return name;
  }

  /** Өөр thread-ээс: дараагийн poll дээр зогсоно (commit хийгээгүй буфер дахин уншигдана). */
  public void stop() {
    running = false;
    consumer.wakeup();
  }
}
