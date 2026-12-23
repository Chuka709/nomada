package mn.nomada.stream.alerts;

import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.time.Clock;
import java.time.Duration;
import java.util.List;
import java.util.Properties;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import mn.nomada.stream.CompactedLoader;
import mn.nomada.stream.Topics;
import mn.nomada.stream.dlq.KafkaDlqWriter;
import mn.nomada.stream.health.ConsumerLag;
import mn.nomada.stream.health.StallWatchdog;
import mn.nomada.stream.metrics.MetricsServer;
import mn.nomada.stream.sink.BatchingConsumer;
import mn.nomada.stream.sink.CentrifugoClient;
import mn.nomada.stream.sink.PgSession;
import mn.nomada.stream.sink.SinkConsumers;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.producer.ProducerConfig;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.streams.KafkaStreams;
import org.apache.kafka.streams.StreamsConfig;
import org.apache.kafka.streams.errors.StreamsUncaughtExceptionHandler.StreamThreadExceptionResponse;
import org.apache.kafka.streams.processor.StateRestoreListener;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;

/**
 * {@code stream alerts} — анхааруулгын дүрэм шалгагч ба төв рүү бичигч (ADR-0019). Үндсэн
 * stream-ээс тусдаа процесс: дүрмийн алдаа, ачаалал газрын зургийг зогсоохгүй.
 */
@Command(
    name = "alerts",
    mixinStandardHelpOptions = true,
    description =
        "telemetry.clean → дүрэм шалгах → alert.events → PostgreSQL alerts, дэлгэцийн цонх")
public final class AlertsCommand implements Runnable {

  private static final Logger LOG = LoggerFactory.getLogger(AlertsCommand.class);

  @Option(names = "--bootstrap", defaultValue = "localhost:9092", description = "Kafka")
  String bootstrap = "localhost:9092";

  @Option(names = "--application-id", defaultValue = "nomada-alerts")
  String applicationId = "nomada-alerts";

  @Option(
      names = "--state-dir",
      defaultValue = "${sys:user.home}/.local/state/nomada-alerts",
      description = "RocksDB state (changelog-оос сэргээгдэнэ)")
  String stateDir = "";

  @Option(names = "--threads", defaultValue = "2", description = "Kafka Streams thread")
  int threads = 2;

  @Option(
      names = "--commit-interval",
      defaultValue = "PT0.2S",
      description = "Transaction-ы давтамж: анхааруулга үүнээс хойш л sink-д харагдана")
  Duration commitInterval = Duration.ofMillis(200);

  @Option(names = "--pg-url", defaultValue = "jdbc:postgresql://localhost:5432/gps")
  String pgUrl = "jdbc:postgresql://localhost:5432/gps";

  @Option(
      names = "--pg-user",
      defaultValue = "gps_alerts",
      description = "gps_alert_sink-ийн гишүүн login (нууц үг: ALERT_SINK_PG_PASSWORD орчноос)")
  String pgUser = "gps_alerts";

  @Option(
      names = "--centrifugo-url",
      defaultValue = "http://localhost:8000",
      description = "Centrifugo HTTP API; хоосон бол дэлгэцийн цонх унтарна (төв хэвээр)")
  String centrifugoUrl = "http://localhost:8000";

  @Option(
      names = "--popup-max-age",
      defaultValue = "PT2M",
      description = "Үүнээс хуучин анхааруулга цонхоор гарахгүй (процесс зогсоод сэргэхэд)")
  Duration popupMaxAge = Duration.ofMinutes(2);

  @Option(names = "--stats-interval", defaultValue = "PT10S")
  Duration statsInterval = Duration.ofSeconds(10);

  @Option(names = "--stall-timeout", defaultValue = "PT5M")
  Duration stallTimeout = Duration.ofMinutes(5);

  @Option(names = "--stall-check-interval", defaultValue = "PT30S")
  Duration stallCheckInterval = Duration.ofSeconds(30);

  @Option(names = "--metrics-port", defaultValue = "9402", description = "0 бол унтраана")
  int metricsPort = 9402;

  @Option(names = "--metrics-host", defaultValue = "0.0.0.0")
  String metricsHost = "0.0.0.0";

  private final CountDownLatch stop = new CountDownLatch(1);
  private final CountDownLatch done = new CountDownLatch(1);
  private volatile boolean stopping;

  /** Нэг хэсэг зогсвол процессыг бүхэлд нь: orchestrator дахин эхлүүлнэ (Main.fail-ийн адил). */
  private void fail(String reason) {
    if (stopping) {
      return;
    }
    LOG.error("{} — процессыг зогсооно", reason);
    Thread.ofPlatform().name("fail-exit").start(() -> System.exit(2));
  }

  @Override
  public void run() {
    Runtime.getRuntime()
        .addShutdownHook(
            new Thread(() -> {
              stopping = true;
              stop.countDown();
              try {
                if (!done.await(60, TimeUnit.SECONDS)) {
                  LOG.warn("alerts: 60 сек-д зогссонгүй");
                }
              } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
              }
            }));
    try {
      serve();
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    } finally {
      done.countDown();
    }
  }

  private void serve() throws InterruptedException {
    PrometheusMeterRegistry meters = MetricsServer.newRegistry("stream-alerts");
    AlertStats stats = new AlertStats(meters);
    RuleBook book = new RuleBook();
    try (MetricsServer metrics = metrics(meters);
        CompactedLoader loader = book.loader(bootstrap)) {
      if (metrics != null) {
        LOG.info("/metrics: {}:{}", metricsHost, metrics.port());
      }
      loader.start();
      // Дүрмийг бүрэн уншиж дуустал тооцож эхлэхгүй: мэдэгдэл хоцорч болно, алдагдахгүй.
      while (!loader.await(Duration.ofSeconds(10))) {
        if (stop.getCount() == 0) {
          return;
        }
        LOG.info("дүрэм ачаалахыг хүлээж байна");
      }
      process(book, stats, meters);
    }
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

  private void process(RuleBook book, AlertStats stats, PrometheusMeterRegistry meters)
      throws InterruptedException {
    // Нууц үгийг аргументаар биш орчноос (ps-д харагдахгүй). Production-д Vault (CLAUDE.md).
    String password =
        System.getenv().getOrDefault("ALERT_SINK_PG_PASSWORD", "gps_alert_sink_local");
    String key = System.getenv().getOrDefault("CENTRIFUGO_API_KEY", "local_api_key");
    CentrifugoClient centrifugo =
        centrifugoUrl.isBlank()
            ? null
            : new CentrifugoClient(centrifugoUrl, key, Duration.ofSeconds(3));
    String sinkGroup = applicationId + "-sink";
    AtomicLong restoreActivity = new AtomicLong();
    ScheduledExecutorService ticker = Executors.newSingleThreadScheduledExecutor();
    try (KafkaDlqWriter dlq = new KafkaDlqWriter(bootstrap);
        AlertSink sink =
            new AlertSink(
                PgSession.jdbc(pgUrl, pgUser, password, "nomada-alerts"),
                dlq,
                centrifugo,
                popupMaxAge,
                Clock.systemUTC(),
                stats);
        ConsumerLag lag = new ConsumerLag(bootstrap, List.of(applicationId, sinkGroup), meters);
        KafkaStreams streams =
            new KafkaStreams(
                AlertTopology.build(book, stats, () -> lag.lag(applicationId)), config());
        StallWatchdog watchdog =
            new StallWatchdog(
                bootstrap, applicationId, stallTimeout, restoreActivity::get, this::fail)) {
      BatchingConsumer consumer =
          new BatchingConsumer(
              "alerts",
              new SinkConsumers(bootstrap).group(sinkGroup, 500),
              Topics.ALERT_EVENTS,
              500,
              Duration.ofMillis(100),
              sink);
      Thread sinkThread =
          Thread.ofPlatform()
              .name("sink-alerts")
              .start(() -> {
                try {
                  consumer.run();
                } catch (RuntimeException e) {
                  LOG.error("alerts sink алдаагаар зогслоо", e);
                }
                fail("alerts sink зогссон");
              });
      streams.setUncaughtExceptionHandler(e -> {
        LOG.error("Kafka Streams алдаа — thread-ийг сольж үргэлжлүүлнэ", e);
        return StreamThreadExceptionResponse.REPLACE_THREAD;
      });
      streams.setStateListener((now, before) -> {
        LOG.info("Kafka Streams: {} → {}", before, now);
        if (now == KafkaStreams.State.ERROR) {
          fail("Kafka Streams ERROR төлөвт орлоо");
        }
      });
      streams.setGlobalStateRestoreListener(new RestoreActivity(restoreActivity));
      streams.start();
      watchdog.start(stallCheckInterval);
      lag.start(stallCheckInterval);
      var unused =
          ticker.scheduleAtFixedRate(
              () -> LOG.info("{}", stats.line()),
              statsInterval.toMillis(),
              statsInterval.toMillis(),
              TimeUnit.MILLISECONDS);
      LOG.info("alerts: {} → {} → {}", Topics.TELEMETRY_CLEAN, Topics.ALERT_EVENTS, pgUrl);
      stop.await();
      consumer.stop();
      sinkThread.join(15_000);
      streams.close(Duration.ofSeconds(30));
    } finally {
      ticker.shutdownNow();
      LOG.info("{}", stats.line());
    }
  }

  Properties config() {
    Properties p = new Properties();
    p.put(StreamsConfig.APPLICATION_ID_CONFIG, applicationId);
    p.put(StreamsConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrap);
    p.put(StreamsConfig.PROCESSING_GUARANTEE_CONFIG, StreamsConfig.EXACTLY_ONCE_V2);
    p.put(StreamsConfig.COMMIT_INTERVAL_MS_CONFIG, commitInterval.toMillis());
    p.put(StreamsConfig.NUM_STREAM_THREADS_CONFIG, threads);
    p.put(StreamsConfig.STATE_DIR_CONFIG, stateDir);
    // Анх асаахад topic-ийн хуучин түүхээс анхааруулга үүсгэхгүй; дараа нь commit хийсэн цэгээс.
    p.put(StreamsConfig.consumerPrefix(ConsumerConfig.AUTO_OFFSET_RESET_CONFIG), "latest");
    p.put(StreamsConfig.producerPrefix(ProducerConfig.COMPRESSION_TYPE_CONFIG), "lz4");
    p.put(StreamsConfig.producerPrefix(ProducerConfig.LINGER_MS_CONFIG), 5);
    p.put(StreamsConfig.producerPrefix(ProducerConfig.DELIVERY_TIMEOUT_MS_CONFIG), 120_000);
    return p;
  }

  /** Төлөв сэргээх нь урагшлал: watchdog гацсан гэж үзэхгүй. */
  private record RestoreActivity(AtomicLong count) implements StateRestoreListener {
    @Override
    public void onRestoreStart(TopicPartition tp, String store, long start, long end) {
      count.incrementAndGet();
    }

    @Override
    public void onBatchRestored(TopicPartition tp, String store, long batchEnd, long n) {
      count.incrementAndGet();
    }

    @Override
    public void onRestoreEnd(TopicPartition tp, String store, long total) {
      count.incrementAndGet();
    }
  }
}
