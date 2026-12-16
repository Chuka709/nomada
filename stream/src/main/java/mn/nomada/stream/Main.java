package mn.nomada.stream;

import io.micrometer.core.instrument.binder.kafka.KafkaStreamsMetrics;
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import io.valkey.DefaultJedisClientConfig;
import io.valkey.HostAndPort;
import io.valkey.JedisPooled;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.sql.DriverManager;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import mn.nomada.stream.dedupe.DedupeTopology;
import mn.nomada.stream.dlq.DlqReplayCommand;
import mn.nomada.stream.dlq.KafkaDlqWriter;
import mn.nomada.stream.groups.UnitGroups;
import mn.nomada.stream.groups.UnitGroupsLoader;
import mn.nomada.stream.health.ConsumerLag;
import mn.nomada.stream.health.StallWatchdog;
import mn.nomada.stream.metrics.MetricsServer;
import mn.nomada.stream.quality.QualityFilter;
import mn.nomada.stream.relay.RelayCommand;
import mn.nomada.stream.sink.BatchingConsumer;
import mn.nomada.stream.sink.CentrifugoSink;
import mn.nomada.stream.sink.ClickHouseSink;
import mn.nomada.stream.sink.CommandStatusSink;
import mn.nomada.stream.sink.RawPacketRows;
import mn.nomada.stream.sink.ValkeySink;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.clients.consumer.RangeAssignor;
import org.apache.kafka.clients.producer.ProducerConfig;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.apache.kafka.streams.KafkaStreams;
import org.apache.kafka.streams.StreamsConfig;
import org.apache.kafka.streams.processor.StateRestoreListener;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import picocli.CommandLine;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;

/**
 * Stream processor (Шат 0 прототип). Гурван хэсэг нэг процесст:
 *
 * <ol>
 *   <li>Kafka Streams (exactly-once): {@code telemetry.decoded} → dedupe → чанар → {@code
 *       telemetry.clean}.
 *   <li>ClickHouse sink (at-least-once, багц): {@code telemetry.clean} → {@code positions}.
 *   <li>Valkey sink (at-least-once, жижиг багц): {@code telemetry.clean} → сүүлийн төлөв.
 *   <li>Centrifugo sink (жижиг багц): {@code telemetry.clean} → tenant-ийн {@code units:<tenant>}
 *       суваг.
 *   <li>Командын үр дүн (ADR-0015): {@code device.command.results} → PostgreSQL {@code
 *       app.apply_command_result()}.
 * </ol>
 *
 * Sink бүр өөрийн consumer group-тэй тул нэг нь унавал (ClickHouse) нөгөө нь (газрын зураг)
 * зогсохгүй (docs/12 «Эвдрэлийн үеийн зан төлөв»).
 */
@Command(
    name = "stream",
    mixinStandardHelpOptions = true,
    subcommands = {RelayCommand.class, DlqReplayCommand.class},
    description = "telemetry.decoded → dedupe, чанар → telemetry.clean → ClickHouse, Valkey")
public final class Main implements Runnable {

  private static final Logger LOG = LoggerFactory.getLogger(Main.class);

  @Option(names = "--bootstrap", defaultValue = "localhost:9092", description = "Kafka")
  String bootstrap = "localhost:9092";

  @Option(names = "--application-id", defaultValue = "nomada-stream")
  String applicationId = "nomada-stream";

  @Option(
      names = "--state-dir",
      defaultValue = "${sys:user.home}/.local/state/nomada-stream",
      description = "RocksDB state (changelog-оос сэргээгдэнэ; /tmp биш — OS цэвэрлэдэг)")
  String stateDir = "";

  @Option(names = "--threads", defaultValue = "2", description = "Kafka Streams thread")
  int threads = 2;

  @Option(
      names = "--guarantee",
      defaultValue = "exactly_once_v2",
      description = "exactly_once_v2 | at_least_once (анхдагч ${DEFAULT-VALUE})")
  String guarantee = StreamsConfig.EXACTLY_ONCE_V2;

  @Option(
      names = "--commit-interval",
      defaultValue = "PT0.1S",
      description = "Kafka Streams commit (EOS-д transaction) давтамж")
  Duration commitInterval = Duration.ofMillis(100);

  @Option(
      names = "--dedupe-window",
      defaultValue = "PT6H",
      description = "Давхардлыг хайх хугацаа (ISO-8601, анхдагч ${DEFAULT-VALUE})")
  Duration dedupeWindow = Duration.ofHours(6);

  @Option(names = "--max-speed-kmh", defaultValue = "300", description = "Үсрэлтийн хязгаар")
  double maxSpeedKmh = 300;

  @Option(names = "--clickhouse-url", defaultValue = "http://localhost:8123")
  String clickhouseUrl = "http://localhost:8123";

  @Option(names = "--clickhouse-db", defaultValue = "gps")
  String clickhouseDb = "gps";

  @Option(names = "--clickhouse-user", defaultValue = "${env:CH_USER:-gps}")
  String clickhouseUser = "gps";

  @Option(names = "--ch-batch", defaultValue = "10000", description = "docs/15: ≥ 10k мөр")
  int chBatch = 10_000;

  @Option(names = "--ch-linger", defaultValue = "PT1S", description = "docs/15: эсвэл 1 сек")
  Duration chLinger = Duration.ofSeconds(1);

  @Option(names = "--valkey", defaultValue = "localhost:6379")
  String valkey = "localhost:6379";

  @Option(names = "--live-batch", defaultValue = "2000")
  int liveBatch = 2000;

  @Option(names = "--live-linger", defaultValue = "PT0.05S")
  Duration liveLinger = Duration.ofMillis(50);

  @Option(
      names = "--centrifugo-url",
      defaultValue = "http://localhost:8000",
      description = "Centrifugo HTTP API; хоосон бол realtime publish унтарна")
  String centrifugoUrl = "http://localhost:8000";

  @Option(
      names = "--realtime-max-age",
      defaultValue = "PT30S",
      description = "server_time нь үүнээс хуучин цэгийг Centrifugo-д тархаахгүй")
  Duration realtimeMaxAge = Duration.ofSeconds(30);

  @Option(names = "--stats-interval", defaultValue = "PT10S")
  Duration statsInterval = Duration.ofSeconds(10);

  @Option(
      names = "--max-reported-speed-kmh",
      defaultValue = "400",
      description = "Төхөөрөмжийн мэдээлсэн хурдны хязгаар (SPEED)")
  double maxReportedSpeedKmh = 400;

  @Option(
      names = "--stall-timeout",
      defaultValue = "PT5M",
      description =
          "Kafka Streams-ийн partition lag-тай атлаа ингэж удаан урагшлахгүй бол процессыг зогсооно"
              + " (дотоод алдаагаар «RUNNING» харагдсаар гацсан үед). Kafka хүрэхгүй хугацааг тоолохгүй")
  Duration stallTimeout = Duration.ofMinutes(5);

  @Option(names = "--stall-check-interval", defaultValue = "PT30S")
  Duration stallCheckInterval = Duration.ofSeconds(30);

  @Option(
      names = "--metrics-port",
      defaultValue = "9401",
      description = "Prometheus /metrics порт, 0 бол унтраана (gateway 9400)")
  int metricsPort = 9401;

  @Option(names = "--metrics-host", defaultValue = "0.0.0.0")
  String metricsHost = "0.0.0.0";

  @Option(
      names = "--command-status-pg-url",
      defaultValue = "jdbc:postgresql://localhost:5432/gps",
      description =
          "Командын үр дүн → PostgreSQL (ADR-0015). Хоосон бол унтраана. PgBouncer-оор ч болно:"
              + " transaction бүр богино, session-ий төлөвгүй")
  String commandStatusPgUrl = "jdbc:postgresql://localhost:5432/gps";

  @Option(
      names = "--command-status-pg-user",
      defaultValue = "gps_command_status_sink",
      description =
          "gps_command_status-ийн гишүүн login (нууц үг: COMMAND_STATUS_PG_PASSWORD орчноос)")
  String commandStatusPgUser = "gps_command_status_sink";

  private volatile boolean stopping;

  /**
   * Нэг хэсэг (sink, Kafka Streams) сэргэхгүйгээр зогсвол процессыг бүхэлд нь зогсооно — эс бөгөөс
   * процесс «эрүүл» харагдаж, тэр хэсгийн өгөгдөл чимээгүй зогсоно. Orchestrator (systemd, k8s)
   * дахин эхлүүлж, commit хийсэн offset-оос үргэлжлүүлнэ.
   */
  private void fail(String reason) {
    LOG.error(
        "{} — процессыг зогсооно (дахин эхлүүлэхэд commit хийсэн offset-оос үргэлжилнэ)", reason);
    // Тусдаа thread: shutdown hook энэ thread-ийг join хийдэг тул энд exit дуудвал гацна.
    Thread.ofPlatform().name("fail-exit").start(() -> System.exit(2));
  }

  public static void main(String[] args) {
    System.exit(new CommandLine(new Main()).execute(args));
  }

  @Override
  public void run() {
    // Нууц үгийг аргументаар биш орчноос (ps-д харагдахгүй). Production-д Vault (CLAUDE.md).
    String chPassword = System.getenv().getOrDefault("CH_PASSWORD", "gps_local");
    Stats stats = new Stats();
    PrometheusMeterRegistry meters = MetricsServer.newRegistry("stream");
    stats.bindTo(meters);
    List<AutoCloseable> binders = new ArrayList<>();
    // Kafka Streams, sink-ийн thread-ээс өмнө: порт эзлэгдсэн бол юу ч асаагүй байхад зогсоно
    // (хяналтгүй ажиллахаас зогссон нь дээр — orchestrator мэднэ).
    MetricsServer metricsServer = null;
    if (metricsPort > 0) {
      try {
        metricsServer = MetricsServer.start(meters, metricsHost, metricsPort);
        LOG.info("/metrics: {}:{}", metricsHost, metricsServer.port());
      } catch (IOException e) {
        throw new UncheckedIOException("/metrics порт " + metricsPort + " нээгдсэнгүй", e);
      }
    }
    MetricsServer metricsToClose = metricsServer;

    QualityFilter.Config quality =
        new QualityFilter.Config(maxSpeedKmh, maxReportedSpeedKmh, 500, Duration.ofHours(1), 2);
    KafkaStreams streams =
        new KafkaStreams(DedupeTopology.build(dedupeWindow, quality, stats), streamsConfig());

    HostAndPort valkeyAddress = HostAndPort.from(valkey);
    JedisPooled valkeyClient =
        new JedisPooled(
            valkeyAddress,
            DefaultJedisClientConfig.builder()
                .connectionTimeoutMillis(2000)
                .socketTimeoutMillis(5000)
                .clientName("nomada-stream")
                .build());

    KafkaDlqWriter dlqWriter = new KafkaDlqWriter(bootstrap);
    List<BatchingConsumer> sinks = new ArrayList<>();
    sinks.add(
        new BatchingConsumer(
            "clickhouse",
            consumer(applicationId + "-clickhouse", chBatch),
            Topics.TELEMETRY_CLEAN,
            chBatch,
            chLinger,
            ClickHouseSink.positions(
                clickhouseUrl,
                clickhouseDb,
                clickhouseUser,
                chPassword,
                Duration.ofSeconds(30),
                stats,
                dlqWriter)));
    // Түүхий ба decode хийгдээгүй пакет → ClickHouse, 30 хоног (M08: түүхий мессеж харагч,
    // танигдаагүй төхөөрөмж). Тусдаа consumer group: телеметрийн sink-ийг саатуулахгүй.
    sinks.add(
        new BatchingConsumer(
            "clickhouse-raw",
            consumer(applicationId + "-clickhouse-raw", chBatch),
            Topics.RAW_PACKETS,
            chBatch,
            chLinger,
            new ClickHouseSink<>(
                RawPacketRows.RAW,
                stats.rawPackets,
                clickhouseUrl,
                clickhouseDb,
                clickhouseUser,
                chPassword,
                Duration.ofSeconds(30),
                stats,
                dlqWriter)));
    sinks.add(
        new BatchingConsumer(
            "clickhouse-undecoded",
            consumer(applicationId + "-clickhouse-undecoded", chBatch),
            Topics.RAW_UNDECODED,
            chBatch,
            chLinger,
            new ClickHouseSink<>(
                RawPacketRows.UNDECODED,
                stats.undecodedPackets,
                clickhouseUrl,
                clickhouseDb,
                clickhouseUser,
                chPassword,
                Duration.ofSeconds(30),
                stats,
                dlqWriter)));
    sinks.add(
        new BatchingConsumer(
            "valkey",
            consumer(applicationId + "-valkey", liveBatch),
            Topics.TELEMETRY_CLEAN,
            liveBatch,
            liveLinger,
            new ValkeySink(valkeyClient, stats)));
    UnitGroups unitGroups = new UnitGroups();
    UnitGroupsLoader unitGroupsLoader = new UnitGroupsLoader(bootstrap, unitGroups);
    if (!centrifugoUrl.isBlank()) {
      unitGroupsLoader.start();
      // Нууц түлхүүрийг орчноос (ps-д харагдахгүй). Production-д Vault.
      String centrifugoKey = System.getenv().getOrDefault("CENTRIFUGO_API_KEY", "local_api_key");
      sinks.add(
          new BatchingConsumer(
              "centrifugo",
              consumer(applicationId + "-centrifugo", liveBatch),
              Topics.TELEMETRY_CLEAN,
              liveBatch,
              liveLinger,
              new CentrifugoSink(
                  centrifugoUrl,
                  centrifugoKey,
                  Duration.ofSeconds(5),
                  realtimeMaxAge,
                  Clock.systemUTC(),
                  stats,
                  unitGroups)));
    }

    CommandStatusSink commandStatus = null;
    if (!commandStatusPgUrl.isBlank()) {
      commandStatus = commandStatusSink(dlqWriter, stats);
      sinks.add(
          new BatchingConsumer(
              "command-status",
              consumer(applicationId + "-command-status", 500),
              Topics.DEVICE_COMMAND_RESULTS,
              500,
              Duration.ofMillis(200),
              commandStatus));
    }
    CommandStatusSink commandStatusToClose = commandStatus;

    CountDownLatch done = new CountDownLatch(1);
    List<Thread> threadsList = new ArrayList<>();
    for (BatchingConsumer sink : sinks) {
      Thread t =
          Thread.ofPlatform()
              .name("sink-" + sink.name())
              .start(() -> {
                try {
                  sink.run();
                } catch (RuntimeException e) {
                  LOG.error("{}: sink алдаагаар зогслоо", sink.name(), e);
                }
                if (!stopping) {
                  fail(sink.name() + " sink зогссон");
                }
              });
      threadsList.add(t);
    }
    streams.setUncaughtExceptionHandler(e -> {
      LOG.error("Kafka Streams алдаа — thread-ийг сольж үргэлжлүүлнэ", e);
      return org.apache.kafka.streams.errors.StreamsUncaughtExceptionHandler
          .StreamThreadExceptionResponse.REPLACE_THREAD;
    });
    streams.setStateListener((now, before) -> {
      LOG.info("Kafka Streams: {} → {}", before, now);
      if (now == KafkaStreams.State.ERROR && !stopping) {
        fail("Kafka Streams ERROR төлөвт орлоо");
      }
    });
    // State store-ыг changelog-оос сэргээх нь удаан диск дээр минутаар үргэлжилнэ — энэ хооронд
    // input offset
    // урагшлахгүй ч гацаагүй. Сэргээлтийн багц бүрийг watchdog-д урагшлал гэж тоолуулна.
    AtomicLong restoreActivity = new AtomicLong();
    streams.setGlobalStateRestoreListener(
        new StateRestoreListener() {
          @Override
          public void onRestoreStart(TopicPartition tp, String store, long start, long end) {
            restoreActivity.incrementAndGet();
          }

          @Override
          public void onBatchRestored(TopicPartition tp, String store, long batchEnd, long n) {
            restoreActivity.incrementAndGet();
          }

          @Override
          public void onRestoreEnd(TopicPartition tp, String store, long total) {
            restoreActivity.incrementAndGet();
          }
        });
    // Kafka Streams + дотоод client-ууд: records-lag-max, process-rate, commit-latency г.м.
    KafkaStreamsMetrics streamsMetrics = new KafkaStreamsMetrics(streams);
    streamsMetrics.bindTo(meters);
    binders.add(streamsMetrics);
    streams.start();
    StallWatchdog watchdog =
        new StallWatchdog(
            bootstrap,
            applicationId,
            stallTimeout,
            restoreActivity::get,
            reason -> {
              if (!stopping) {
                fail(reason);
              }
            });
    watchdog.start(stallCheckInterval);
    List<String> lagGroups = new ArrayList<>();
    lagGroups.add(applicationId);
    for (BatchingConsumer sink : sinks) {
      lagGroups.add(applicationId + "-" + sink.name());
    }
    ConsumerLag consumerLag = new ConsumerLag(bootstrap, lagGroups, meters);
    consumerLag.start(stallCheckInterval);
    binders.add(consumerLag);

    ScheduledExecutorService ticker = Executors.newSingleThreadScheduledExecutor();
    var unused =
        ticker.scheduleAtFixedRate(
            () -> LOG.info("{}", stats.line()),
            statsInterval.toMillis(),
            statsInterval.toMillis(),
            TimeUnit.MILLISECONDS);

    Runtime.getRuntime()
        .addShutdownHook(
            new Thread(() -> {
              stopping = true;
              LOG.info("Зогсож байна");
              watchdog.close();
              sinks.forEach(BatchingConsumer::stop);
              for (Thread t : threadsList) {
                try {
                  t.join(15_000);
                } catch (InterruptedException e) {
                  Thread.currentThread().interrupt();
                }
              }
              for (AutoCloseable binder : binders) {
                try {
                  binder.close();
                } catch (Exception e) {
                  LOG.warn("метрик binder хаах", e);
                }
              }
              if (metricsToClose != null) {
                metricsToClose.close();
              }
              streams.close(Duration.ofSeconds(30));
              unitGroupsLoader.close();
              if (commandStatusToClose != null) {
                commandStatusToClose.close();
              }
              dlqWriter.close();
              ticker.shutdown();
              valkeyClient.close();
              LOG.info("{}", stats.line());
              done.countDown();
            }));
    LOG.info(
        "stream: {} → {} → ClickHouse {} + Valkey {} + Centrifugo {}",
        Topics.TELEMETRY_DECODED,
        Topics.TELEMETRY_CLEAN,
        clickhouseUrl,
        valkey,
        centrifugoUrl.isBlank() ? "(унтраасан)" : centrifugoUrl);
    try {
      done.await();
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }
  }

  private CommandStatusSink commandStatusSink(KafkaDlqWriter dlqWriter, Stats stats) {
    // Нууц үгийг аргументаар биш орчноос (ps-д харагдахгүй). Production-д Vault (CLAUDE.md).
    String password =
        System.getenv().getOrDefault("COMMAND_STATUS_PG_PASSWORD", "gps_command_status_local");
    Properties jdbc = new Properties();
    jdbc.setProperty("user", commandStatusPgUser);
    jdbc.setProperty("password", password);
    jdbc.setProperty("ApplicationName", "nomada-command-status");
    jdbc.setProperty("connectTimeout", "10");
    jdbc.setProperty("socketTimeout", "30");
    jdbc.setProperty("tcpKeepAlive", "true");
    // PgBouncer (transaction mode)-д server-side prepared statement-гүй.
    jdbc.setProperty("prepareThreshold", "0");
    String url = commandStatusPgUrl;
    return new CommandStatusSink(() -> DriverManager.getConnection(url, jdbc), dlqWriter, stats);
  }

  private Properties streamsConfig() {
    Properties p = new Properties();
    p.put(StreamsConfig.APPLICATION_ID_CONFIG, applicationId);
    p.put(StreamsConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrap);
    p.put(StreamsConfig.PROCESSING_GUARANTEE_CONFIG, guarantee);
    p.put(StreamsConfig.COMMIT_INTERVAL_MS_CONFIG, commitInterval.toMillis());
    p.put(StreamsConfig.NUM_STREAM_THREADS_CONFIG, threads);
    p.put(StreamsConfig.STATE_DIR_CONFIG, stateDir);
    p.put(StreamsConfig.consumerPrefix(ConsumerConfig.AUTO_OFFSET_RESET_CONFIG), "earliest");
    p.put(StreamsConfig.producerPrefix(ProducerConfig.COMPRESSION_TYPE_CONFIG), "lz4");
    p.put(StreamsConfig.producerPrefix(ProducerConfig.LINGER_MS_CONFIG), 5);
    p.put(StreamsConfig.producerPrefix(ProducerConfig.DELIVERY_TIMEOUT_MS_CONFIG), 120_000);
    return p;
  }

  private KafkaConsumer<String, byte[]> consumer(String group, int maxPoll) {
    return new KafkaConsumer<>(
        Map.<String, Object>of(
            ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG,
            bootstrap,
            ConsumerConfig.GROUP_ID_CONFIG,
            group,
            ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG,
            false,
            ConsumerConfig.AUTO_OFFSET_RESET_CONFIG,
            "earliest",
            // telemetry.clean-ийг transaction-оор бичдэг (EOS) — зөвхөн commit болсныг уншина.
            ConsumerConfig.ISOLATION_LEVEL_CONFIG,
            "read_committed",
            ConsumerConfig.MAX_POLL_RECORDS_CONFIG,
            maxPoll,
            // Eager rebalance: BatchingConsumer буферээ хаяж, commit хийсэн offset-оос дахин
            // уншина.
            ConsumerConfig.PARTITION_ASSIGNMENT_STRATEGY_CONFIG,
            RangeAssignor.class.getName(),
            ConsumerConfig.GROUP_PROTOCOL_CONFIG,
            "classic"),
        new StringDeserializer(),
        new ByteArrayDeserializer());
  }
}
