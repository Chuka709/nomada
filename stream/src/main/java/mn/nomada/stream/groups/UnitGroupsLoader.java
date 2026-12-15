package mn.nomada.stream.groups;

import com.google.protobuf.InvalidProtocolBufferException;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import mn.nomada.stream.Topics;
import org.apache.kafka.clients.consumer.CloseOptions;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.ConsumerRecord;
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
 * {@code unit.groups}-ийг эхнээс нь уншиж {@link UnitGroups}-д хийгээд шинэчлэлийг дагана. Consumer
 * group-гүй (instance бүр бүтэн хуулбар). Gateway-ийн {@code RegistryLoader}-оос ялгаа: stream-ийг
 * зогсоохгүй — topic алга эсвэл Kafka унавал дахин оролдож, тэр хооронд бүлгийн суваг унтарна
 * (fail-closed), tenant-ийн суваг хэвээр.
 */
public final class UnitGroupsLoader implements AutoCloseable {

  private static final Logger LOG = LoggerFactory.getLogger(UnitGroupsLoader.class);
  private static final Duration POLL = Duration.ofMillis(500);
  private static final Duration RETRY = Duration.ofSeconds(5);
  private static final Duration LIVENESS = Duration.ofSeconds(15);
  private static final Duration LIVENESS_TIMEOUT = Duration.ofSeconds(10);

  private final String bootstrap;
  private final UnitGroups groups;
  private final Thread thread;
  private volatile @Nullable KafkaConsumer<String, byte[]> consumer;
  private volatile boolean closed;

  public UnitGroupsLoader(String bootstrap, UnitGroups groups) {
    this.bootstrap = bootstrap;
    this.groups = groups;
    this.thread = new Thread(this::run, "unit-groups-loader");
    this.thread.setDaemon(true);
  }

  public void start() {
    thread.start();
  }

  private KafkaConsumer<String, byte[]> newConsumer() {
    Properties props = new Properties();
    props.put(ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrap);
    props.put(ConsumerConfig.CLIENT_ID_CONFIG, "stream-unit-groups");
    props.put(ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG, "false");
    props.put(ConsumerConfig.AUTO_OFFSET_RESET_CONFIG, "earliest");
    // Relay нь transaction ашигладаггүй ч ирээдүйд ашиглавал commit болоогүйг үл тооно.
    props.put(ConsumerConfig.ISOLATION_LEVEL_CONFIG, "read_committed");
    // Гадагш дуудлага бүр timeout-той (CLAUDE.md).
    props.put(ConsumerConfig.DEFAULT_API_TIMEOUT_MS_CONFIG, "30000");
    props.put(ConsumerConfig.REQUEST_TIMEOUT_MS_CONFIG, "15000");
    return new KafkaConsumer<>(props, new StringDeserializer(), new ByteArrayDeserializer());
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
        // Ачаалал амжилтгүй эсвэл брокертой холбоо тасарсан: бүлгийн суваг унтарч, эхнээс дахин
        // уншина.
        groups.markNotReady();
        LOG.warn(
            "unit.groups уншиж чадсангүй — бүлгийн суваг унтарсан, {} дараа дахин: {}",
            RETRY,
            e.toString());
      } finally {
        c.close(CloseOptions.timeout(Duration.ofSeconds(5)));
        consumer = null;
      }
      if (!pause()) {
        return;
      }
    }
  }

  private void follow(KafkaConsumer<String, byte[]> c) {
    List<PartitionInfo> infos = c.partitionsFor(Topics.UNIT_GROUPS);
    if (infos == null || infos.isEmpty()) {
      throw new IllegalStateException("topic алга: " + Topics.UNIT_GROUPS);
    }
    List<TopicPartition> partitions =
        infos.stream().map(i -> new TopicPartition(i.topic(), i.partition())).toList();
    c.assign(partitions);
    c.seekToBeginning(partitions);
    Map<TopicPartition, Long> end = c.endOffsets(partitions);
    long nextCheck = System.nanoTime() + LIVENESS.toNanos();
    while (!closed) {
      // poll() брокер унасан үед алдаа шидэхгүй, хоосон буцаадаг — хуулбар чимээгүй хуучирч,
      // хасагдсан
      // гишүүнчлэлээр publish хийсээр байх эрсдэлтэй. Тиймээс брокертой холбоо байгааг үе үе
      // шалгана;
      // амжилтгүй бол (эсвэл poll алдаа) бүлгийн сувгийг унтрааж (run → markNotReady) эхнээс дахин
      // уншина.
      for (ConsumerRecord<String, byte[]> record : c.poll(POLL)) {
        apply(record);
      }
      if (System.nanoTime() >= nextCheck) {
        var unused = c.endOffsets(partitions, LIVENESS_TIMEOUT);
        nextCheck = System.nanoTime() + LIVENESS.toNanos();
      }
      if (!groups.ready() && reached(c, end)) {
        groups.markReady();
        LOG.info("unit.groups: {} машины бүлгийг ачааллаа — бүлгийн суваг асав", groups.size());
      }
    }
  }

  private boolean pause() {
    try {
      Thread.sleep(RETRY.toMillis());
      return !closed;
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      return false;
    }
  }

  private static boolean reached(KafkaConsumer<String, byte[]> c, Map<TopicPartition, Long> end) {
    for (Map.Entry<TopicPartition, Long> e : end.entrySet()) {
      if (c.position(e.getKey()) < e.getValue()) {
        return false;
      }
    }
    return true;
  }

  private void apply(ConsumerRecord<String, byte[]> record) {
    String key = record.key();
    byte @Nullable [] value = record.value();
    if (key == null) {
      LOG.warn("unit.groups: түлхүүргүй бичлэг, offset {}", record.offset());
      return;
    }
    if (value == null) {
      groups.apply(key, null);
      return;
    }
    try {
      groups.apply(key, mn.nomada.schemas.unit.v1.UnitGroups.parseFrom(value));
    } catch (InvalidProtocolBufferException e) {
      groups.invalidate(key.toLowerCase(Locale.ROOT), "protobuf");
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
