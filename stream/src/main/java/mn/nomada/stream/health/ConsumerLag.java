package mn.nomada.stream.health;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicLong;
import org.apache.kafka.clients.admin.Admin;
import org.apache.kafka.clients.admin.AdminClientConfig;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Consumer group бүрийн нийт lag (бичлэгээр) — {@code stream_consumer_lag{group=…}} (docs/15:
 * consumer lag). Kafka client-ийн өөрийн {@code records-lag-max} нь partition бүрээр (cardinality
 * өндөр, MetricsServer хасдаг) бөгөөд sink-ийн consumer-уудыг хамардаггүй тул Admin-аар тооцно.
 *
 * <p>Transactional topic (telemetry.clean) дээр гүйцсэн group ч partition бүрт ~1 харагдана
 * (transaction marker) — анхааруулгын босгыг partition-ийн тооноос дээш тавина. Уншиж чадаагүй бол
 * NaN (хоосон биш, «мэдэгдэхгүй»).
 */
public final class ConsumerLag implements AutoCloseable {

  private static final Logger LOG = LoggerFactory.getLogger(ConsumerLag.class);
  private static final long UNKNOWN = -1;

  private final Admin admin;
  private final Duration callTimeout = Duration.ofSeconds(10);
  private final Map<String, AtomicLong> lags = new LinkedHashMap<>();
  private final ScheduledExecutorService ticker =
      Executors.newSingleThreadScheduledExecutor(
          r -> Thread.ofPlatform().daemon().name("consumer-lag").unstarted(r));

  public ConsumerLag(String bootstrap, List<String> groups, MeterRegistry registry) {
    Properties p = new Properties();
    p.put(AdminClientConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrap);
    p.put(AdminClientConfig.CLIENT_ID_CONFIG, "nomada-stream-lag");
    p.put(AdminClientConfig.REQUEST_TIMEOUT_MS_CONFIG, (int) callTimeout.toMillis());
    p.put(AdminClientConfig.DEFAULT_API_TIMEOUT_MS_CONFIG, (int) callTimeout.toMillis());
    this.admin = Admin.create(p);
    for (String group : groups) {
      AtomicLong lag = new AtomicLong(UNKNOWN);
      lags.put(group, lag);
      Gauge.builder("stream.consumer.lag", lag, ConsumerLag::value)
          .description("Group-ийн committed offset-оос хойших бичлэг (бүх partition-ийн нийлбэр)")
          .baseUnit("records")
          .tag("group", group)
          .register(registry);
    }
  }

  private static double value(AtomicLong lag) {
    long v = lag.get();
    return v == UNKNOWN ? Double.NaN : v;
  }

  /** Сүүлд уншсан нийт хоцрол; сөрөг — мэдэгдэхгүй. */
  public long lag(String group) {
    AtomicLong lag = lags.get(group);
    return lag == null ? UNKNOWN : lag.get();
  }

  public void start(Duration interval) {
    var unused =
        ticker.scheduleWithFixedDelay(this::tick, 0, interval.toMillis(), TimeUnit.MILLISECONDS);
  }

  void tick() {
    lags.forEach((group, lag) -> {
      try {
        long sum = 0;
        for (StallDetector.Offsets o : GroupOffsets.read(admin, group, callTimeout).values()) {
          sum += Math.max(0, o.end() - o.committed());
        }
        lag.set(sum);
      } catch (ExecutionException | TimeoutException | RuntimeException e) {
        if (lag.getAndSet(UNKNOWN) != UNKNOWN) {
          LOG.warn("{}: lag уншиж чадсангүй: {}", group, e.toString());
        }
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
      }
    });
  }

  @Override
  public void close() {
    ticker.shutdownNow();
    admin.close(Duration.ofSeconds(5));
  }
}
