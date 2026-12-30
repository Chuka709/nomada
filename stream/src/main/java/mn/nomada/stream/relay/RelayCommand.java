package mn.nomada.stream.relay;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.sql.DriverManager;
import java.time.Duration;
import java.util.Locale;
import java.util.Properties;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import mn.nomada.stream.metrics.MetricsServer;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;

/**
 * {@code stream relay} — PostgreSQL outbox → Kafka (ADR-0011, docs/02). Stream-ээс тусдаа процесс
 * (нэг image). Нэг л replica ажиллуулна (хоёр дахь нь түгжээнд хүлээнэ — алдаа биш, ашиггүй).
 */
@Command(
    name = "relay",
    mixinStandardHelpOptions = true,
    description = "Outbox (PostgreSQL) → Kafka: device.registry, unit.groups, integration.events")
public final class RelayCommand implements Runnable {

  private static final Logger LOG = LoggerFactory.getLogger(RelayCommand.class);
  private static final Duration MAX_BACKOFF = Duration.ofSeconds(30);
  private static final Duration GAUGE_INTERVAL = Duration.ofSeconds(10);

  @Option(
      names = "--pg-url",
      defaultValue = "jdbc:postgresql://localhost:5432/gps",
      description =
          "PostgreSQL (PgBouncer биш: урт transaction-гүй ч FOR UPDATE + prepared statement)")
  String pgUrl = "jdbc:postgresql://localhost:5432/gps";

  @Option(
      names = "--pg-user",
      defaultValue = "gps_outbox_relay",
      description = "gps_relay-ийн гишүүн login (нууц үг: RELAY_PG_PASSWORD орчноос)")
  String pgUser = "gps_outbox_relay";

  @Option(names = "--bootstrap", defaultValue = "localhost:9092", description = "Kafka")
  String bootstrap = "localhost:9092";

  @Option(names = "--batch", defaultValue = "500")
  int batch = 500;

  @Option(names = "--idle", defaultValue = "PT0.5S", description = "Хоосон үед хүлээх")
  Duration idle = Duration.ofMillis(500);

  @Option(names = "--send-timeout", defaultValue = "PT45S", description = "Багцын Kafka баталгаа")
  Duration sendTimeout = Duration.ofSeconds(45);

  @Option(names = "--stats-interval", defaultValue = "PT30S")
  Duration statsInterval = Duration.ofSeconds(30);

  @Option(names = "--metrics-port", defaultValue = "9409", description = "0 бол унтраана")
  int metricsPort = 9409;

  @Option(names = "--metrics-host", defaultValue = "0.0.0.0")
  String metricsHost = "0.0.0.0";

  /**
   * Сүүлд амжилттай уншсан дүн. Сан, Kafka унавал шинэчлэгдэхгүй: амжилтын цаг хоцорсноор мэднэ.
   */
  private volatile double pending = Double.NaN;

  private volatile double oldestSec = Double.NaN;
  private volatile double lastSuccessSec;

  private final CountDownLatch stop = new CountDownLatch(1);
  private final CountDownLatch done = new CountDownLatch(1);

  @Override
  public void run() {
    // Нууц үгийг аргументаар биш орчноос (ps-д харагдахгүй). Production-д Vault (CLAUDE.md).
    String password = System.getenv().getOrDefault("RELAY_PG_PASSWORD", "gps_relay_local");
    Properties jdbc = new Properties();
    jdbc.setProperty("user", pgUser);
    jdbc.setProperty("password", password);
    jdbc.setProperty("ApplicationName", "nomada-outbox-relay");
    jdbc.setProperty("connectTimeout", "10");
    jdbc.setProperty("socketTimeout", "60");
    jdbc.setProperty("tcpKeepAlive", "true");

    // SIGTERM: давталтыг зогсоож, одоогийн багц (commit эсвэл rollback) дуустал хүлээнэ. Main
    // thread-ийг
    // join хийхгүй: хэвийн гаралтад тэр thread System.exit дотор hook-ийг хүлээдэг тул гацна.
    Runtime.getRuntime()
        .addShutdownHook(
            new Thread(() -> {
              stop.countDown();
              try {
                if (!done.await(20, TimeUnit.SECONDS)) {
                  LOG.warn("outbox relay: 20 сек-д зогссонгүй — багц rollback болно");
                }
              } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
              }
            }));

    PrometheusMeterRegistry meters = MetricsServer.newRegistry("relay");
    bindTo(meters);
    try (MetricsServer metrics = metrics(meters);
        KafkaPublisher kafka = new KafkaPublisher(bootstrap);
        OutboxRelay relay =
            new OutboxRelay(
                () -> DriverManager.getConnection(pgUrl, jdbc),
                kafka,
                batch,
                sendTimeout,
                Duration.ofSeconds(15))) {
      if (metrics != null) {
        LOG.info("/metrics: {}:{}", metricsHost, metrics.port());
      }
      LOG.info("outbox relay: {} → {} (багц {})", pgUrl, bootstrap, batch);
      loop(relay);
    } finally {
      done.countDown();
    }
    LOG.info("outbox relay зогслоо");
  }

  void bindTo(MeterRegistry meters) {
    Gauge.builder("relay.outbox.pending", this, r -> r.pending)
        .description("Kafka руу илгээгээгүй outbox мөр")
        .register(meters);
    Gauge.builder("relay.outbox.oldest", this, r -> r.oldestSec)
        .description("Хамгийн хуучин илгээгээгүй мөрийн нас")
        .baseUnit("seconds")
        .register(meters);
    Gauge.builder("relay.last.success.timestamp", this, r -> r.lastSuccessSec)
        .description("Сан, Kafka хоёуланд нь хүрсэн сүүлийн цаг")
        .baseUnit("seconds")
        .register(meters);
  }

  void observed(OutboxRelay.Backlog b) {
    pending = b.count();
    oldestSec = b.oldestAgeSec();
    lastSuccessSec = System.currentTimeMillis() / 1000.0;
  }

  private @Nullable MetricsServer metrics(PrometheusMeterRegistry meters) {
    if (metricsPort <= 0) {
      return null;
    }
    try {
      return MetricsServer.start(meters, metricsHost, metricsPort);
    } catch (IOException e) {
      throw new UncheckedIOException("/metrics порт " + metricsPort + " нээгдсэнгүй", e);
    }
  }

  private void loop(OutboxRelay relay) {
    Duration backoff = Duration.ofMillis(500);
    long published = 0;
    long nextStats = System.nanoTime() + statsInterval.toNanos();
    long nextGauge = System.nanoTime();
    while (stop.getCount() > 0) {
      try {
        int n = relay.runOnce();
        published += n;
        backoff = Duration.ofMillis(500);
        if (System.nanoTime() >= nextGauge) {
          observed(relay.backlog());
          nextGauge = System.nanoTime() + GAUGE_INTERVAL.toNanos();
        }
        if (System.nanoTime() >= nextStats) {
          OutboxRelay.Backlog b = relay.backlog();
          LOG.info(
              String.format(
                  Locale.ROOT,
                  "outbox: нийтэлсэн=%d хүлээгдэж буй=%d хамгийн хуучин=%.1fs",
                  published,
                  b.count(),
                  b.oldestAgeSec()));
          nextStats = System.nanoTime() + statsInterval.toNanos();
        }
        if (n < batch && await(idle)) {
          return;
        }
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
        return;
      } catch (Exception e) {
        LOG.warn("outbox relay: {} — {} дараа дахин", e.toString(), backoff);
        if (await(backoff)) {
          return;
        }
        Duration next = backoff.multipliedBy(2);
        backoff = next.compareTo(MAX_BACKOFF) > 0 ? MAX_BACKOFF : next;
      }
    }
  }

  /** true = зогсох дохио ирсэн. */
  private boolean await(Duration d) {
    try {
      return stop.await(d.toMillis(), TimeUnit.MILLISECONDS);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      return true;
    }
  }
}
