package mn.nomada.stream;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import org.apache.kafka.clients.consumer.CloseOptions;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.consumer.ConsumerRecords;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.common.PartitionInfo;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.errors.WakeupException;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Compacted topic-уудыг эхнээс нь уншиж {@link Copy}-д хийгээд шинэчлэлийг дагана (дүрэм, маршрутын
 * цэг). Consumer group-гүй: процесс бүр бүтэн хуулбартай.
 */
public final class CompactedLoader implements AutoCloseable {

  private static final Logger LOG = LoggerFactory.getLogger(CompactedLoader.class);
  private static final Duration POLL = Duration.ofMillis(200);
  private static final Duration RETRY = Duration.ofSeconds(5);
  private static final Duration LIVENESS = Duration.ofSeconds(15);
  private static final Duration LIVENESS_TIMEOUT = Duration.ofSeconds(10);

  /** Нэг бүтэн хуулбар; зөвхөн loader thread дуудна. */
  public interface Copy {
    /** Нэг бичлэг; {@code value == null} — tombstone. */
    void apply(String topic, String key, byte @Nullable [] value);

    /** Уншсан багцын өөрчлөлтийг хэрэглэгдэхүйц болгоно. */
    void compile();

    /** Анхны бүрэн уншилт дууссан: хуучин хуулбарыг үүгээр солино. */
    void install();
  }

  private final String bootstrap;
  private final String name;
  private final List<String> topics;
  private final Supplier<? extends Copy> copies;
  private final Thread thread;
  private final CountDownLatch loaded = new CountDownLatch(1);
  private volatile @Nullable KafkaConsumer<String, byte[]> consumer;
  private volatile boolean closed;

  public CompactedLoader(
      String bootstrap, String name, List<String> topics, Supplier<? extends Copy> copies) {
    this.bootstrap = bootstrap;
    this.name = name;
    this.topics = topics;
    this.copies = copies;
    this.thread = new Thread(this::run, name + "-loader");
    this.thread.setDaemon(true);
  }

  public void start() {
    thread.start();
  }

  /** true — анхны ачаалал дууссан. */
  public boolean await(Duration timeout) throws InterruptedException {
    return loaded.await(timeout.toMillis(), TimeUnit.MILLISECONDS);
  }

  private KafkaConsumer<String, byte[]> newConsumer() {
    Properties p = new Properties();
    p.put(ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrap);
    p.put(ConsumerConfig.CLIENT_ID_CONFIG, "stream-" + name);
    p.put(ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG, "false");
    p.put(ConsumerConfig.AUTO_OFFSET_RESET_CONFIG, "earliest");
    p.put(ConsumerConfig.ISOLATION_LEVEL_CONFIG, "read_committed");
    // Гадагш дуудлага бүр timeout-той (CLAUDE.md).
    p.put(ConsumerConfig.DEFAULT_API_TIMEOUT_MS_CONFIG, "30000");
    p.put(ConsumerConfig.REQUEST_TIMEOUT_MS_CONFIG, "15000");
    return new KafkaConsumer<>(p, new StringDeserializer(), new ByteArrayDeserializer());
  }

  private void run() {
    while (!closed) {
      KafkaConsumer<String, byte[]> c = newConsumer();
      consumer = c;
      try {
        follow(c);
      } catch (WakeupException e) {
        return; // close()
      } catch (RuntimeException e) {
        if (closed) {
          return;
        }
        LOG.warn(
            "{}: уншиж чадсангүй — {} {} дараа дахин: {}",
            name,
            loaded.getCount() == 0 ? "өмнөх хуулбараар үргэлжилнэ," : "шалгалт эхлээгүй,",
            RETRY,
            e.toString());
      } finally {
        c.close(CloseOptions.timeout(Duration.ofSeconds(5)));
        consumer = null;
      }
      try {
        Thread.sleep(RETRY.toMillis());
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
        return;
      }
    }
  }

  private void follow(KafkaConsumer<String, byte[]> c) {
    List<TopicPartition> partitions =
        topics.stream()
            .flatMap(t -> {
              List<PartitionInfo> infos = c.partitionsFor(t);
              if (infos == null || infos.isEmpty()) {
                throw new IllegalStateException("topic алга: " + t);
              }
              return infos.stream().map(i -> new TopicPartition(i.topic(), i.partition()));
            })
            .toList();
    c.assign(partitions);
    c.seekToBeginning(partitions);
    Map<TopicPartition, Long> end = c.endOffsets(partitions);
    Copy copy = copies.get();
    boolean complete = false;
    long nextCheck = System.nanoTime() + LIVENESS.toNanos();
    while (!closed) {
      ConsumerRecords<String, byte[]> records = c.poll(POLL);
      for (ConsumerRecord<String, byte[]> r : records) {
        if (r.key() != null) {
          copy.apply(r.topic(), r.key(), r.value());
        }
      }
      if (complete) {
        copy.compile();
      } else if (end.entrySet().stream().allMatch(e -> c.position(e.getKey()) >= e.getValue())) {
        copy.compile();
        copy.install();
        complete = true;
        loaded.countDown();
        LOG.info("{}: {}", name, copy);
      }
      // poll() брокер унасан үед алдаа шидэхгүй: холбоо байгааг үе үе шалгаж, үгүй бол эхнээс дахин
      // уншина.
      if (System.nanoTime() >= nextCheck) {
        var unused = c.endOffsets(partitions, LIVENESS_TIMEOUT);
        nextCheck = System.nanoTime() + LIVENESS.toNanos();
      }
    }
  }

  @Override
  public void close() {
    closed = true;
    KafkaConsumer<String, byte[]> c = consumer;
    if (c != null) {
      c.wakeup();
    }
    thread.interrupt();
    try {
      thread.join(10_000);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }
  }
}
