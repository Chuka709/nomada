package mn.nomada.gateway.command;

import com.google.protobuf.InvalidProtocolBufferException;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import mn.nomada.gateway.Topics;
import mn.nomada.schemas.device.v1.DeviceCommand;
import mn.nomada.schemas.device.v1.DeviceCommandResult;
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
 * {@code device.commands} ба {@code device.command.results}-ийг эхнээс нь (retention 7 хоног) уншиж
 * {@link CommandQueue}-д хийнэ, дараа нь шинэчлэлийг дагана (ADR-0015). Consumer group ашиглахгүй —
 * instance бүр бүх partition-ийг уншина, команд аль instance-д холбогдсон төхөөрөмжид очихыг мэдэх
 * шаардлагагүй. Gateway порт нээхээс өмнө {@link #start} дуусна: эс бөгөөс дахин асахад аль хэдийн
 * илгээсэн командыг (үр дүн нь уншигдаагүй) дахин илгээнэ.
 */
public final class CommandLoader implements AutoCloseable {

  private static final Logger LOG = LoggerFactory.getLogger(CommandLoader.class);
  private static final Duration POLL = Duration.ofMillis(500);
  private static final Duration RETRY = Duration.ofSeconds(5);
  private static final Duration PRUNE = Duration.ofMinutes(1);

  private final KafkaConsumer<String, byte[]> consumer;
  private final CommandQueue queue;
  private final CountDownLatch caughtUp = new CountDownLatch(1);
  private final Thread thread;
  private volatile @Nullable Throwable failure;

  public CommandLoader(String bootstrapServers, CommandQueue queue) {
    this.queue = queue;
    Properties props = new Properties();
    props.put(ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrapServers);
    props.put(ConsumerConfig.CLIENT_ID_CONFIG, "gateway-commands");
    props.put(ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG, "false");
    props.put(ConsumerConfig.AUTO_OFFSET_RESET_CONFIG, "earliest");
    // Гадагш дуудлага бүр timeout-той (CLAUDE.md).
    props.put(ConsumerConfig.DEFAULT_API_TIMEOUT_MS_CONFIG, "30000");
    props.put(ConsumerConfig.REQUEST_TIMEOUT_MS_CONFIG, "15000");
    this.consumer =
        new KafkaConsumer<>(props, new StringDeserializer(), new ByteArrayDeserializer());
    this.thread = new Thread(this::run, "command-loader");
    this.thread.setDaemon(true);
  }

  /** Эхлүүлж, хоёр topic-ийн одоогийн төгсгөл хүртэл уншиж дуустал хүлээнэ. */
  public void start(Duration timeout) throws InterruptedException {
    thread.start();
    boolean ready = caughtUp.await(timeout.toMillis(), TimeUnit.MILLISECONDS);
    Throwable error = failure;
    if (error != null) {
      throw new IllegalStateException("device.commands уншиж чадсангүй", error);
    }
    if (!ready) {
      throw new IllegalStateException("device.commands " + timeout + "-д уншиж дууссангүй");
    }
  }

  private void run() {
    try {
      List<TopicPartition> partitions = new ArrayList<>();
      for (String topic : List.of(Topics.DEVICE_COMMAND_RESULTS, Topics.DEVICE_COMMANDS)) {
        List<PartitionInfo> infos = consumer.partitionsFor(topic);
        if (infos == null || infos.isEmpty()) {
          throw new IllegalStateException("topic алга: " + topic);
        }
        infos.forEach(i -> partitions.add(new TopicPartition(i.topic(), i.partition())));
      }
      consumer.assign(partitions);
      consumer.seekToBeginning(partitions);
      Map<TopicPartition, Long> end = consumer.endOffsets(partitions);
      long nextPrune = System.nanoTime() + PRUNE.toNanos();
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
          LOG.error("device.commands-ийг уншиж чадсангүй — {}-ийн дараа дахин", RETRY, e);
          if (!pause()) {
            break;
          }
          continue;
        }
        if (caughtUp.getCount() > 0 && reached(end)) {
          LOG.info("device.commands: {} команд хүлээгдэж байна", queue.size());
          caughtUp.countDown();
        }
        if (System.nanoTime() - nextPrune > 0) {
          queue.prune(Instant.now());
          nextPrune = System.nanoTime() + PRUNE.toNanos();
        }
      }
    } catch (WakeupException e) {
      // close()
    } catch (RuntimeException e) {
      failure = e;
      LOG.error("device.commands-ийг уншихад алдаа", e);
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
    byte @Nullable [] value = record.value();
    if (value == null) {
      return;
    }
    try {
      if (record.topic().equals(Topics.DEVICE_COMMANDS)) {
        queue.onCommand(DeviceCommand.parseFrom(value), Instant.now());
      } else {
        queue.onResult(DeviceCommandResult.parseFrom(value));
      }
    } catch (InvalidProtocolBufferException e) {
      LOG.warn("{}: эвдэрсэн бичлэг (offset {})", record.topic(), record.offset(), e);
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
