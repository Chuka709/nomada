package mn.nomada.stream.health;

import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.Properties;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Consumer;
import java.util.function.LongSupplier;
import org.apache.kafka.clients.admin.Admin;
import org.apache.kafka.clients.admin.AdminClientConfig;
import org.apache.kafka.clients.admin.ListOffsetsOptions;
import org.apache.kafka.clients.admin.ListOffsetsResult.ListOffsetsResultInfo;
import org.apache.kafka.clients.admin.OffsetSpec;
import org.apache.kafka.clients.consumer.OffsetAndMetadata;
import org.apache.kafka.common.IsolationLevel;
import org.apache.kafka.common.TopicPartition;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * {@link StallDetector}-ийг Kafka Admin-аар тэжээнэ: {@code interval} тутам group-ийн committed
 * offset ба partition-ийн end (read_committed LSO)-ийг уншина. Гацсан бол {@code onStall}-ийг нэг
 * удаа дуудаж зогсоно. Admin-ийн дуудлага бүр {@code callTimeout}-той (CLAUDE.md «Гадагш дуудлага
 * бүр timeout-той»).
 *
 * <p>{@code activity} нь offset-оос гадуурх урагшлалын тоолуур (state store сэргээлтийн багц) —
 * өөрчлөгдвөл гацалтын цагийг тэглэнэ.
 */
public final class StallWatchdog implements AutoCloseable {

  private static final Logger LOG = LoggerFactory.getLogger(StallWatchdog.class);

  private final String group;
  private final Admin admin;
  private final StallDetector detector;
  private final Consumer<String> onStall;
  private final LongSupplier activity;
  private long lastActivity;
  private final Duration callTimeout;
  private final ScheduledExecutorService ticker =
      Executors.newSingleThreadScheduledExecutor(
          r -> Thread.ofPlatform().daemon().name("stall-watchdog").unstarted(r));
  private volatile boolean fired;
  private boolean unreachableLogged;

  public StallWatchdog(
      String bootstrap,
      String group,
      Duration timeout,
      LongSupplier activity,
      Consumer<String> onStall) {
    this.group = group;
    this.detector = new StallDetector(timeout);
    this.activity = activity;
    this.lastActivity = activity.getAsLong();
    this.onStall = onStall;
    this.callTimeout = Duration.ofSeconds(10);
    Properties p = new Properties();
    p.put(AdminClientConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrap);
    p.put(AdminClientConfig.CLIENT_ID_CONFIG, group + "-watchdog");
    p.put(AdminClientConfig.REQUEST_TIMEOUT_MS_CONFIG, (int) callTimeout.toMillis());
    p.put(AdminClientConfig.DEFAULT_API_TIMEOUT_MS_CONFIG, (int) callTimeout.toMillis());
    this.admin = Admin.create(p);
  }

  public void start(Duration interval) {
    var unused =
        ticker.scheduleWithFixedDelay(
            this::tick, interval.toMillis(), interval.toMillis(), TimeUnit.MILLISECONDS);
  }

  private void tick() {
    if (fired) {
      return;
    }
    Map<TopicPartition, StallDetector.Offsets> offsets;
    try {
      offsets = read();
    } catch (ExecutionException | TimeoutException | RuntimeException e) {
      detector.unknown();
      if (!unreachableLogged) {
        LOG.warn("{}: offset уншиж чадсангүй — гацалтын цагийг зогсоолоо: {}", group, e.toString());
        unreachableLogged = true;
      }
      return;
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      return;
    }
    unreachableLogged = false;
    long a = activity.getAsLong();
    if (a != lastActivity) {
      lastActivity = a;
      detector.progressElsewhere();
    }
    Optional<String> stall = detector.observe(offsets, System.currentTimeMillis());
    if (stall.isPresent()) {
      fired = true;
      onStall.accept(group + " гацсан — " + stall.get());
    }
  }

  private Map<TopicPartition, StallDetector.Offsets> read()
      throws ExecutionException, InterruptedException, TimeoutException {
    long ms = callTimeout.toMillis();
    Map<TopicPartition, OffsetAndMetadata> committed =
        admin
            .listConsumerGroupOffsets(group)
            .partitionsToOffsetAndMetadata()
            .get(ms, TimeUnit.MILLISECONDS);
    Map<TopicPartition, OffsetSpec> request = new HashMap<>();
    committed.forEach((tp, om) -> {
      if (om != null) {
        request.put(tp, OffsetSpec.latest());
      }
    });
    if (request.isEmpty()) {
      return Map.of();
    }
    Map<TopicPartition, ListOffsetsResultInfo> ends =
        admin
            .listOffsets(request, new ListOffsetsOptions(IsolationLevel.READ_COMMITTED))
            .all()
            .get(ms, TimeUnit.MILLISECONDS);
    Map<TopicPartition, StallDetector.Offsets> out = new HashMap<>();
    ends.forEach((tp, info) -> {
      OffsetAndMetadata om = committed.get(tp);
      if (om != null) {
        out.put(tp, new StallDetector.Offsets(om.offset(), info.offset()));
      }
    });
    return out;
  }

  @Override
  public void close() {
    ticker.shutdownNow();
    admin.close(Duration.ofSeconds(5));
  }
}
