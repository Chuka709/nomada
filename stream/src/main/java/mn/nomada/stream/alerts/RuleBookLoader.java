package mn.nomada.stream.alerts;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import mn.nomada.stream.Topics;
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
 * {@code alert.rules}, {@code geofences}, {@code unit.groups}-ийг эхнээс нь уншиж {@link
 * RuleBook}-д хийгээд шинэчлэлийг дагана. Consumer group-гүй: процесс бүр бүтэн хуулбартай.
 */
public final class RuleBookLoader implements AutoCloseable {

  private static final Logger LOG = LoggerFactory.getLogger(RuleBookLoader.class);
  private static final List<String> TOPICS =
      List.of(Topics.ALERT_RULES, Topics.GEOFENCES, Topics.UNIT_GROUPS);
  private static final Duration POLL = Duration.ofMillis(200);
  private static final Duration RETRY = Duration.ofSeconds(5);
  private static final Duration LIVENESS = Duration.ofSeconds(15);
  private static final Duration LIVENESS_TIMEOUT = Duration.ofSeconds(10);

  private final String bootstrap;
  private final RuleBook book;
  private final Thread thread;
  private final CountDownLatch loaded = new CountDownLatch(1);
  private volatile @Nullable KafkaConsumer<String, byte[]> consumer;
  private volatile boolean closed;

  public RuleBookLoader(String bootstrap, RuleBook book) {
    this.bootstrap = bootstrap;
    this.book = book;
    this.thread = new Thread(this::run, "rule-book-loader");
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
    p.put(ConsumerConfig.CLIENT_ID_CONFIG, "stream-rule-book");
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
            "дүрэм уншиж чадсангүй — {} {} дараа дахин: {}",
            book.ready() ? "өмнөх хуулбараар үргэлжилнэ," : "шалгалт эхлээгүй,",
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
        TOPICS.stream()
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
    RuleBook.Copy copy = new RuleBook.Copy();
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
        book.replace(copy);
        complete = true;
        loaded.countDown();
        LOG.info("{} дүрэм, {} геозон ачааллаа", copy.ruleCount(), copy.zoneCount());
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
