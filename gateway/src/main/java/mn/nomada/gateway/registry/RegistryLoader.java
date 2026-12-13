package mn.nomada.gateway.registry;

import com.google.protobuf.InvalidProtocolBufferException;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import mn.nomada.gateway.Topics;
import mn.nomada.schemas.device.v1.DeviceRegistryEntry;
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
 * {@code device.registry}-ийг эхнээс нь уншиж {@link DeviceRegistry}-д хийнэ, дараа нь шинэчлэлийг
 * дагана. Consumer group ашиглахгүй (instance бүр бүтэн хуулбар барина). Gateway порт нээхээс өмнө
 * {@link #start} дуусах ёстой — эс бөгөөс бүртгэлтэй төхөөрөмжийг «танигдаагүй» гэж татгалзана.
 */
public final class RegistryLoader implements AutoCloseable {

  private static final Logger LOG = LoggerFactory.getLogger(RegistryLoader.class);
  private static final Duration POLL = Duration.ofMillis(500);
  private static final Duration RETRY = Duration.ofSeconds(5);

  private final KafkaConsumer<String, byte[]> consumer;
  private final DeviceRegistry registry;
  private final CountDownLatch caughtUp = new CountDownLatch(1);
  private final Thread thread;
  private volatile @Nullable Throwable failure;

  public RegistryLoader(String bootstrapServers, DeviceRegistry registry) {
    this.registry = registry;
    Properties props = new Properties();
    props.put(ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrapServers);
    props.put(ConsumerConfig.CLIENT_ID_CONFIG, "gateway-registry");
    props.put(ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG, "false");
    props.put(ConsumerConfig.AUTO_OFFSET_RESET_CONFIG, "earliest");
    // Гадагш дуудлага бүр timeout-той (CLAUDE.md).
    props.put(ConsumerConfig.DEFAULT_API_TIMEOUT_MS_CONFIG, "30000");
    props.put(ConsumerConfig.REQUEST_TIMEOUT_MS_CONFIG, "15000");
    this.consumer =
        new KafkaConsumer<>(props, new StringDeserializer(), new ByteArrayDeserializer());
    this.thread = new Thread(this::run, "registry-loader");
    this.thread.setDaemon(true);
  }

  /** Эхлүүлж, topic-ийн одоогийн төгсгөл хүртэл уншиж дуустал хүлээнэ. */
  public void start(Duration timeout) throws InterruptedException {
    thread.start();
    boolean ready = caughtUp.await(timeout.toMillis(), TimeUnit.MILLISECONDS);
    Throwable error = failure;
    if (error != null) {
      throw new IllegalStateException("device.registry уншиж чадсангүй", error);
    }
    if (!ready) {
      throw new IllegalStateException("device.registry " + timeout + "-д уншиж дууссангүй");
    }
  }

  private void run() {
    try {
      List<PartitionInfo> infos = consumer.partitionsFor(Topics.DEVICE_REGISTRY);
      if (infos == null || infos.isEmpty()) {
        throw new IllegalStateException("topic алга: " + Topics.DEVICE_REGISTRY);
      }
      List<TopicPartition> partitions =
          infos.stream().map(i -> new TopicPartition(i.topic(), i.partition())).toList();
      consumer.assign(partitions);
      consumer.seekToBeginning(partitions);
      Map<TopicPartition, Long> end = consumer.endOffsets(partitions);
      while (!Thread.currentThread().isInterrupted()) {
        try {
          for (ConsumerRecord<String, byte[]> record : consumer.poll(POLL)) {
            apply(record);
          }
        } catch (WakeupException e) {
          throw e;
        } catch (RuntimeException e) {
          if (caughtUp.getCount() > 0) {
            throw e; // эхний ачаалал — start() алдаа өгнө
          }
          // Ажиллаж байх үед: одоогийн бүртгэлээр үргэлжилж, дахин оролдоно.
          LOG.error(
              "device.registry-ийн шинэчлэлийг уншиж чадсангүй — {}-ийн дараа дахин", RETRY, e);
          if (!pause()) {
            break;
          }
          continue;
        }
        if (caughtUp.getCount() > 0 && reached(end)) {
          LOG.info("device.registry: {} төхөөрөмж ачааллаа", registry.size());
          caughtUp.countDown();
        }
      }
    } catch (WakeupException e) {
      // close()
    } catch (RuntimeException e) {
      failure = e;
      LOG.error("device.registry-г уншихад алдаа", e);
    } finally {
      caughtUp.countDown();
      consumer.close(CloseOptions.timeout(Duration.ofSeconds(5)));
    }
  }

  private static boolean pause() {
    try {
      Thread.sleep(RETRY.toMillis());
      return true;
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      return false;
    }
  }

  private boolean reached(Map<TopicPartition, Long> end) {
    for (Map.Entry<TopicPartition, Long> e : end.entrySet()) {
      if (consumer.position(e.getKey()) < e.getValue()) {
        return false;
      }
    }
    return true;
  }

  private void apply(ConsumerRecord<String, byte[]> record) {
    String key = record.key();
    byte @Nullable [] value = record.value();
    if (key == null) {
      LOG.warn("device.registry: түлхүүргүй бичлэг, offset {}", record.offset());
      return;
    }
    if (value == null) {
      registry.apply(key, null);
      return;
    }
    try {
      registry.apply(key, DeviceRegistryEntry.parseFrom(value));
    } catch (InvalidProtocolBufferException e) {
      LOG.warn("device.registry: эвдэрсэн бичлэг {} (offset {})", key, record.offset(), e);
    }
  }

  @Override
  public void close() {
    consumer.wakeup();
    try {
      thread.join(10_000);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }
  }
}
