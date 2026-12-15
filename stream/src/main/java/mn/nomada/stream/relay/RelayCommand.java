package mn.nomada.stream.relay;

import java.sql.DriverManager;
import java.time.Duration;
import java.util.Locale;
import java.util.Properties;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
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

    try (KafkaPublisher kafka = new KafkaPublisher(bootstrap);
        OutboxRelay relay =
            new OutboxRelay(
                () -> DriverManager.getConnection(pgUrl, jdbc),
                kafka,
                batch,
                sendTimeout,
                Duration.ofSeconds(15))) {
      LOG.info("outbox relay: {} → {} (багц {})", pgUrl, bootstrap, batch);
      loop(relay);
    } finally {
      done.countDown();
    }
    LOG.info("outbox relay зогслоо");
  }

  private void loop(OutboxRelay relay) {
    Duration backoff = Duration.ofMillis(500);
    long published = 0;
    long nextStats = System.nanoTime() + statsInterval.toNanos();
    while (stop.getCount() > 0) {
      try {
        int n = relay.runOnce();
        published += n;
        backoff = Duration.ofMillis(500);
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
