package mn.nomada.gateway;

import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import java.io.IOException;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Properties;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import mn.nomada.gateway.command.CommandLoader;
import mn.nomada.gateway.command.CommandQueue;
import mn.nomada.gateway.kafka.KafkaRecordSink;
import mn.nomada.gateway.kafka.LogSink;
import mn.nomada.gateway.kafka.QueuedLogSink;
import mn.nomada.gateway.metrics.MetricsServer;
import mn.nomada.gateway.pipeline.Messages;
import mn.nomada.gateway.protocol.FifotrackSpec;
import mn.nomada.gateway.protocol.Gps103Spec;
import mn.nomada.gateway.protocol.Gt06Spec;
import mn.nomada.gateway.protocol.H02Spec;
import mn.nomada.gateway.protocol.MeitrackSpec;
import mn.nomada.gateway.protocol.ProtocolSpec;
import mn.nomada.gateway.protocol.RuptelaSpec;
import mn.nomada.gateway.protocol.TeltonikaSpec;
import mn.nomada.gateway.protocol.WialonSpec;
import mn.nomada.gateway.registry.DeviceRegistry;
import mn.nomada.gateway.registry.RegistryLoader;
import mn.nomada.gateway.reprocess.ReprocessCommand;
import mn.nomada.gateway.server.GatewayServer;
import mn.nomada.schemas.device.v1.DeviceRegistryEntry;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.ProducerConfig;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.clients.producer.RecordMetadata;
import org.apache.kafka.common.serialization.ByteArraySerializer;
import org.apache.kafka.common.serialization.StringSerializer;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import picocli.CommandLine;
import picocli.CommandLine.Command;
import picocli.CommandLine.ITypeConverter;
import picocli.CommandLine.Option;

/**
 * Gateway: {@code run} (сервер), {@code reprocess} (задраагүй пакетыг дахин задлах, ADR-0044),
 * {@code register} (dev: симуляторын IMEI-г бүртгэх).
 */
@Command(
    name = "gateway",
    mixinStandardHelpOptions = true,
    subcommands = {Main.Run.class, Main.Register.class, ReprocessCommand.class},
    description = "Nomada gateway (M08): төхөөрөмж → decode → Kafka (acks=all) → ACK.")
public final class Main implements Runnable {

  private static final Logger LOG = LoggerFactory.getLogger(Main.class);

  /**
   * raw.undecoded-ийн decoder_version: gateway/traccar/upstream.txt-ийн commit (тест тулгана).
   * Decoder засагдсаны дараа ямар пакетыг дахин боловсруулахыг үүгээр шийднэ.
   */
  public static final String DECODER_VERSION = "traccar-d49e5f2";

  public static void main(String[] args) {
    System.exit(
        new CommandLine(new Main())
            .registerConverter(Duration.class, new DurationConverter())
            .execute(args));
  }

  @Override
  public void run() {
    CommandLine.usage(this, System.err);
  }

  @Command(name = "run", mixinStandardHelpOptions = true, description = "Gateway-г ажиллуулна.")
  static final class Run implements Callable<Integer> {
    @Option(names = "--kafka", description = "Kafka bootstrap (анхдагч: ${DEFAULT-VALUE})")
    String kafka = "localhost:9092";

    @Option(names = "--host", description = "Сонсох хаяг (анхдагч: ${DEFAULT-VALUE})")
    String host = "0.0.0.0";

    @Option(
        names = "--teltonika-port",
        description = "Teltonika порт, 0 бол унтраана (анхдагч: ${DEFAULT-VALUE})")
    int teltonikaPort = new TeltonikaSpec().defaultPort();

    @Option(
        names = "--gt06-port",
        description = "GT06 порт, 0 бол унтраана (анхдагч: ${DEFAULT-VALUE})")
    int gt06Port = new Gt06Spec().defaultPort();

    @Option(
        names = "--wialon-port",
        description = "Wialon IPS порт, 0 бол унтраана (анхдагч: ${DEFAULT-VALUE})")
    int wialonPort = new WialonSpec().defaultPort();

    @Option(
        names = "--h02-port",
        description = "H02 порт, 0 бол унтраана (анхдагч: ${DEFAULT-VALUE})")
    int h02Port = new H02Spec().defaultPort();

    @Option(
        names = "--gps103-port",
        description = "GPS103 (TK103) порт, 0 бол унтраана (анхдагч: ${DEFAULT-VALUE})")
    int gps103Port = new Gps103Spec().defaultPort();

    @Option(
        names = "--ruptela-port",
        description = "Ruptela порт, 0 бол унтраана (анхдагч: ${DEFAULT-VALUE})")
    int ruptelaPort = new RuptelaSpec().defaultPort();

    @Option(
        names = "--meitrack-port",
        description = "Meitrack порт, 0 бол унтраана (анхдагч: ${DEFAULT-VALUE})")
    int meitrackPort = new MeitrackSpec().defaultPort();

    @Option(
        names = "--fifotrack-port",
        description = "Fifotrack порт, 0 бол унтраана (анхдагч: ${DEFAULT-VALUE})")
    int fifotrackPort = new FifotrackSpec().defaultPort();

    @Option(
        names = "--site",
        description = "dc1 | dc2 — DC хоорондын dedupe (анхдагч: ${DEFAULT-VALUE})")
    String site = "dc1";

    @Option(names = "--instance", description = "Pod/instance нэр (анхдагч: hostname)")
    String instance = "";

    @Option(names = "--idle", description = "Чимээгүй холболтыг хаах (анхдагч: ${DEFAULT-VALUE})")
    Duration idle = GatewayServer.DEFAULT_IDLE;

    @Option(
        names = "--registry-timeout",
        description =
            "Эхлэхэд Kafka, device.registry-г хүлээх дээд хугацаа (анхдагч: ${DEFAULT-VALUE})")
    Duration registryTimeout = Duration.ofSeconds(60);

    @Option(
        names = "--shutdown-timeout",
        description = "Унтрахдаа Kafka-гийн баталгааг хүлээх (анхдагч: ${DEFAULT-VALUE})")
    Duration shutdownTimeout = Duration.ofSeconds(30);

    @Option(
        names = "--drain-delay",
        description =
            "SIGTERM-ийн дараа /ready 503 болоод шинэ холболт авсаар байх хугацаа: load balancer"
                + " мэдэж амжина (анхдагч: ${DEFAULT-VALUE})")
    Duration drainDelay = Duration.ZERO;

    @Option(
        names = "--drain-rate",
        description =
            "Унтрахдаа секундэд чөлөөлөх холболт, 0 бол бүгдийг нэг дор (анхдагч: ${DEFAULT-VALUE})")
    int drainRate = 200;

    @Option(
        names = "--reuse-port",
        description =
            "Нэг серверт шинэ, хуучин gateway ижил портыг зэрэг сонсоно (SO_REUSEPORT). Хоёуланд нь"
                + " өгнө; --instance, --metrics-port өөр байна")
    boolean reusePort;

    @Option(
        names = "--stats",
        description = "Тоолуурыг логт бичих давтамж (анхдагч: ${DEFAULT-VALUE})")
    Duration statsInterval = Duration.ofSeconds(10);

    @Option(
        names = "--metrics-port",
        description = "Prometheus /metrics порт, 0 бол унтраана (анхдагч: ${DEFAULT-VALUE})")
    int metricsPort = 9400;

    @Option(
        names = "--metrics-host",
        description = "/metrics-ийн сонсох хаяг (анхдагч: ${DEFAULT-VALUE})")
    String metricsHost = "0.0.0.0";

    @Override
    public Integer call() throws Exception {
      if (drainRate < 0) {
        throw new IllegalArgumentException("--drain-rate сөрөг байж болохгүй");
      }
      String name = instance.isEmpty() ? hostname() : instance;
      DeviceRegistry registry = new DeviceRegistry();
      Stats stats = new Stats();
      PrometheusMeterRegistry meters = MetricsServer.newRegistry("gateway", "site", site);
      stats.bindTo(meters);
      RegistryLoader loader = new RegistryLoader(kafka, registry);
      loader.start(registryTimeout);
      // ADR-0015: илгээсэн командын үр дүнг уншиж дуусахаас өмнө порт нээвэл дахин илгээнэ.
      CommandQueue commands = new CommandQueue();
      CommandLoader commandLoader = new CommandLoader(kafka, commands);
      commandLoader.start(registryTimeout);
      KafkaRecordSink sink = new KafkaRecordSink(kafka, "gateway-" + name);
      AutoCloseable producerMetrics = sink.bindTo(meters);
      sink.warmUp(
          registryTimeout,
          Topics.RAW_PACKETS,
          Topics.TELEMETRY_DECODED,
          Topics.RAW_UNDECODED,
          Topics.DEVICE_COMMAND_RESULTS);
      @Nullable QueuedLogSink connectionLog = connectionLog(sink, stats);
      GatewayServer server =
          new GatewayServer(
              registry,
              sink,
              new Messages(site, name, DECODER_VERSION),
              stats,
              idle,
              commands,
              connectionLog != null ? connectionLog : LogSink.NONE);
      server.bindTo(meters);
      AtomicBoolean ready = new AtomicBoolean();
      @Nullable MetricsServer metrics =
          metricsPort > 0
              ? MetricsServer.start(meters, metricsHost, metricsPort, ready::get)
              : null;
      bindIfEnabled(server, new TeltonikaSpec(), teltonikaPort);
      bindIfEnabled(server, new Gt06Spec(), gt06Port);
      bindIfEnabled(server, new WialonSpec(), wialonPort);
      bindIfEnabled(server, new H02Spec(), h02Port);
      bindIfEnabled(server, new Gps103Spec(), gps103Port);
      bindIfEnabled(server, new RuptelaSpec(), ruptelaPort);
      bindIfEnabled(server, new MeitrackSpec(), meitrackPort);
      bindIfEnabled(server, new FifotrackSpec(), fifotrackPort);
      if (server.ports().isEmpty()) {
        throw new IllegalArgumentException("Нэг ч протоколын порт нээгээгүй");
      }

      ScheduledExecutorService ticker = Executors.newSingleThreadScheduledExecutor();
      ticker.scheduleAtFixedRate(
          () -> {
            try {
              LOG.info("{} {}", stats.snapshot(), sink.latencySummary());
            } catch (RuntimeException e) {
              // Алдаа scheduleAtFixedRate-ийг чимээгүй зогсоохгүй байх.
              LOG.warn("тоолуурын лог", e);
            }
          },
          statsInterval.toMillis(),
          statsInterval.toMillis(),
          TimeUnit.MILLISECONDS);

      CountDownLatch stopped = new CountDownLatch(1);
      Runtime.getRuntime()
          .addShutdownHook(
              new Thread(
                  () -> {
                    LOG.info("Унтарч байна: холболтуудыг чөлөөлж, хүлээгдэж буй ACK-ийг дуусгана");
                    ready.set(false);
                    try {
                      Thread.sleep(drainDelay.toMillis());
                      if (drainRate > 0) {
                        server.drain(drainRate);
                      }
                      server.shutdown(shutdownTimeout);
                      if (connectionLog != null) {
                        connectionLog.close(Duration.ofSeconds(5));
                      }
                      producerMetrics.close();
                      sink.close();
                      commandLoader.close();
                      loader.close();
                    } catch (InterruptedException e) {
                      Thread.currentThread().interrupt();
                    } catch (Exception e) {
                      LOG.warn("Унтрах үеийн алдаа", e);
                    } finally {
                      if (metrics != null) {
                        metrics.close();
                      }
                      ticker.shutdownNow();
                      LOG.info("{} {}", stats.snapshot(), sink.latencySummary());
                      stopped.countDown();
                    }
                  },
                  "shutdown"));
      ready.set(true);
      LOG.info(
          "Gateway {} бэлэн (site={}, бүртгэл={}, /metrics={})",
          name,
          site,
          registry.size(),
          metrics == null ? "унтраалттай" : metricsHost + ":" + metrics.port());
      stopped.await();
      return 0;
    }

    /** Topic байхгүй бол түүхгүйгээр ажиллана: төхөөрөмжийн өгөгдөл үүнээс хамаарахгүй. */
    private static @Nullable QueuedLogSink connectionLog(KafkaRecordSink sink, Stats stats) {
      try {
        sink.warmUp(Duration.ofSeconds(5), Topics.DEVICE_CONNECTIONS);
      } catch (org.apache.kafka.common.KafkaException e) {
        LOG.warn(
            "{} topic бэлэн биш, холболтын түүх бичихгүй: {}",
            Topics.DEVICE_CONNECTIONS,
            e.toString());
        return null;
      }
      return new QueuedLogSink(sink, stats.connectionEventsDropped);
    }

    private void bindIfEnabled(GatewayServer server, ProtocolSpec spec, int port)
        throws InterruptedException {
      if (port > 0) {
        server.bind(spec, host, port, reusePort);
      }
    }

    private static String hostname() {
      try {
        return InetAddress.getLocalHost().getHostName();
      } catch (UnknownHostException e) {
        return "gateway-" + Ids.shortRandom();
      }
    }
  }

  /**
   * Local dev: симуляторын IMEI-уудыг ({@code --imei-base}, тоо) {@code device.registry}-д
   * бүртгэнэ. Production-д бүртгэлийг API outbox-оор бичнэ (docs/02) — энэ команд түүнийг орлохгүй.
   */
  @Command(
      name = "register",
      mixinStandardHelpOptions = true,
      description = "Симуляторын IMEI-уудыг device.registry-д бүртгэнэ (зөвхөн local dev).")
  static final class Register implements Callable<Integer> {
    @Option(names = "--kafka", description = "Kafka bootstrap (анхдагч: ${DEFAULT-VALUE})")
    String kafka = "localhost:9092";

    @Option(names = "--count", required = true, description = "Төхөөрөмжийн тоо")
    int count;

    @Option(
        names = "--imei-base",
        description = "Симуляторын --imei-base-тэй ижил (анхдагч: ${DEFAULT-VALUE})")
    long imeiBase = 100_000_000L;

    @Option(names = "--protocol", description = "Протокол (анхдагч: ${DEFAULT-VALUE})")
    String protocol = "teltonika";

    @Option(
        names = "--tenant",
        description = "Tenant UUID (анхдагч: ${DEFAULT-VALUE} — local туршилтын)")
    String tenant = "00000000-0000-7000-8000-000000000001";

    @Option(
        names = "--unit-ids",
        description =
            "Файл: мөр бүрт unit UUID — i-р IMEI-г i-р мөрийн unit-д холбоно (seed-ийн tenant-ийн"
                + " машинуудыг симулятороор хөдөлгөх, scripts/dev/sim-map.sh). Байхгүй бол IMEI-гээс.")
    @Nullable Path unitIds;

    @Option(names = "--inactive", description = "Идэвхгүй гэж бүртгэнэ")
    boolean inactive;

    @Option(names = "--delete", description = "Tombstone (бүртгэлээс хасна)")
    boolean delete;

    @Override
    public Integer call() throws Exception {
      Properties props = new Properties();
      props.put(ProducerConfig.BOOTSTRAP_SERVERS_CONFIG, kafka);
      props.put(ProducerConfig.ACKS_CONFIG, "all");
      props.put(ProducerConfig.ENABLE_IDEMPOTENCE_CONFIG, "true");
      props.put(ProducerConfig.DELIVERY_TIMEOUT_MS_CONFIG, "30000");
      props.put(ProducerConfig.REQUEST_TIMEOUT_MS_CONFIG, "15000");
      props.put(ProducerConfig.MAX_BLOCK_MS_CONFIG, "15000");
      UUID.fromString(tenant); // буруу бол picocli алдаа болгоно
      List<UUID> units = unitIds == null ? null : readUnitIds(unitIds, count);
      // Unix микросекунд — PostgreSQL-ийн outbox trigger-тэй ижил нэгж (20261216000100).
      // Тэгэхгүй бол сангийн бичлэг (µs, илүү том) энэ хэрэгслийн бүртгэлийг «хуучин» гэж дарна.
      Instant now = Instant.now();
      long version = now.getEpochSecond() * 1_000_000L + now.getNano() / 1_000;
      List<Future<RecordMetadata>> sends = new ArrayList<>(count);
      try (KafkaProducer<String, byte[]> producer =
          new KafkaProducer<>(props, new StringSerializer(), new ByteArraySerializer())) {
        for (int i = 0; i < count; i++) {
          String imei = imei(imeiBase, i);
          byte[] value =
              delete
                  ? null
                  : DeviceRegistryEntry.newBuilder()
                      .setDeviceIdentifier(imei)
                      .setTenantId(tenant)
                      .setUnitId((units == null ? unitId(imei) : units.get(i)).toString())
                      .setProtocol(protocol)
                      .setActive(!inactive)
                      .setVersion(version)
                      .setUpdatedAt(
                          com.google.protobuf.Timestamp.newBuilder()
                              .setSeconds(Instant.now().getEpochSecond()))
                      .build()
                      .toByteArray();
          sends.add(producer.send(new ProducerRecord<>(Topics.DEVICE_REGISTRY, imei, value)));
        }
        producer.flush();
      }
      int failed = 0;
      Throwable first = null;
      for (Future<RecordMetadata> send : sends) {
        try {
          send.get(30, TimeUnit.SECONDS);
        } catch (ExecutionException | TimeoutException e) {
          failed++;
          if (first == null) {
            first = e instanceof ExecutionException && e.getCause() != null ? e.getCause() : e;
          }
        }
      }
      if (first != null) {
        System.err.printf(
            Locale.ROOT, "device.registry: %d/%d бичиж чадсангүй — %s%n", failed, count, first);
        return 1;
      }
      System.out.printf(
          Locale.ROOT,
          "device.registry: %d төхөөрөмж %s (IMEI %s …)%n",
          count,
          delete ? "хасав" : inactive ? "идэвхгүй" : "идэвхтэй",
          imei(imeiBase, 0));
      return 0;
    }
  }

  /** Симуляторын {@code Imei.of}-той ижил: «00» + 12 оронтой serial + Luhn. */
  public static String imei(long base, int index) {
    String body = "00" + String.format(Locale.ROOT, "%012d", base + index);
    int sum = 0;
    for (int i = 0; i < body.length(); i++) {
      int d = body.charAt(body.length() - 1 - i) - '0';
      if (i % 2 == 0) {
        d *= 2;
        if (d > 9) {
          d -= 9;
        }
      }
      sum += d;
    }
    return body + (10 - sum % 10) % 10;
  }

  /**
   * {@code --unit-ids} файл: мөр бүрт UUID, хоосон ба {@code #}-ээр эхэлсэн мөрийг алгасна. Эхний
   * {@code count} мөрийг буцаана; цөөн бол алдаа (симуляторын IMEI бүр unit-тай байх ёстой).
   */
  static List<UUID> readUnitIds(Path file, int count) throws IOException {
    List<UUID> ids = new ArrayList<>();
    int lineNo = 0;
    for (String raw : Files.readAllLines(file, StandardCharsets.UTF_8)) {
      lineNo++;
      String line = raw.strip();
      if (line.isEmpty() || line.startsWith("#")) {
        continue;
      }
      try {
        ids.add(UUID.fromString(line));
      } catch (IllegalArgumentException e) {
        throw new IllegalArgumentException(
            String.format(Locale.ROOT, "%s:%d: UUID биш — '%s'", file, lineNo, line), e);
      }
    }
    if (ids.size() < count) {
      throw new IllegalArgumentException(
          String.format(
              Locale.ROOT, "%s: %d unit байна, --count=%d хэрэгтэй", file, ids.size(), count));
    }
    return List.copyOf(ids.subList(0, count));
  }

  /** IMEI-ээс тогтмол unit_id (дахин бүртгэхэд өөрчлөгдөхгүй). */
  static UUID unitId(String imei) {
    return UUID.nameUUIDFromBytes(("nomada-dev-unit:" + imei).getBytes(StandardCharsets.UTF_8));
  }

  static final class DurationConverter implements ITypeConverter<Duration> {
    @Override
    public Duration convert(String value) {
      String v = value.trim().toLowerCase(Locale.ROOT);
      int split = 0;
      while (split < v.length() && Character.isDigit(v.charAt(split))) {
        split++;
      }
      if (split == 0 || split == v.length()) {
        throw new CommandLine.TypeConversionException("Хугацаа: 500ms, 10s, 5m — '" + value + "'");
      }
      long n = Long.parseLong(v.substring(0, split));
      return switch (v.substring(split)) {
        case "ms" -> Duration.ofMillis(n);
        case "s" -> Duration.ofSeconds(n);
        case "m" -> Duration.ofMinutes(n);
        case "h" -> Duration.ofHours(n);
        default ->
            throw new CommandLine.TypeConversionException("Нэгж: ms, s, m, h — '" + value + "'");
      };
    }
  }
}
