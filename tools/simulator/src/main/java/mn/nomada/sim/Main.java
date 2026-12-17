package mn.nomada.sim;

import java.io.IOException;
import java.io.PrintStream;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import mn.nomada.sim.client.Report;
import mn.nomada.sim.client.Scenario;
import mn.nomada.sim.client.SimConfig;
import mn.nomada.sim.client.Simulation;
import mn.nomada.sim.proto.Protocol;
import mn.nomada.sim.proto.Protocols;
import mn.nomada.sim.sink.SinkServer;
import org.jspecify.annotations.Nullable;
import picocli.CommandLine;
import picocli.CommandLine.Command;
import picocli.CommandLine.ITypeConverter;
import picocli.CommandLine.Option;

/** Төхөөрөмжийн симулятор: {@code run} (төхөөрөмжүүд) ба {@code sink} (туршилтын сервер). */
@Command(
    name = "simulator",
    mixinStandardHelpOptions = true,
    exitCodeOnInvalidInput = Main.EXIT_ERROR,
    subcommands = {Main.Run.class, Main.Sink.class, CanaryCommand.class, ReplayCommand.class},
    description =
        "GPS төхөөрөмжийн симулятор (Teltonika, GT06, Wialon IPS, H02, GPS103, Ruptela, Meitrack, Fifotrack). Дэлгэрэнгүй: docs/17-local-development.md")
public final class Main implements Runnable {
  /** Бичлэг алдагдсан (хаягдсан эсвэл хар хайрцагт ACK-гүй үлдсэн). */
  public static final int EXIT_LOSS = 2;

  /**
   * Буруу аргумент эсвэл гүйцэтгэлийн алдаа. Буруу аргументын picocli-ийн анхдагч 2 нь {@link
   * #EXIT_LOSS}-тэй давхцах тул команд бүрийн {@code exitCodeOnInvalidInput}-ээр солино;
   * гүйцэтгэлийн алдаа picocli-д аль хэдийн 1.
   */
  public static final int EXIT_ERROR = 1;

  /**
   * {@code malformed}: gateway CRC эвдэрсэн пакетыг баталгаажуулсан (3 нь simulate.sh-д
   * «хийгдээгүй»).
   */
  public static final int EXIT_ACCEPTED_MALFORMED = 4;

  public static void main(String[] args) {
    System.exit(commandLine().execute(args));
  }

  static CommandLine commandLine() {
    return new CommandLine(new Main())
        .registerConverter(Duration.class, new DurationConverter())
        .setCaseInsensitiveEnumValuesAllowed(true);
  }

  @Override
  public void run() {
    CommandLine.usage(this, System.err);
  }

  @Command(
      name = "run",
      mixinStandardHelpOptions = true,
      exitCodeOnInvalidInput = Main.EXIT_ERROR,
      description = "N төхөөрөмжийг gateway руу холбож тогтмол давтамжаар бичлэг илгээнэ.")
  static final class Run implements Callable<Integer> {
    @Option(names = "--host", description = "Gateway хост (анхдагч: ${DEFAULT-VALUE})")
    String host = "127.0.0.1";

    @Option(
        names = "--protocol",
        description =
            "teltonika | gt06 | wialon | h02 | gps103 | ruptela | meitrack | meitrack-ccc |"
                + " fifotrack | fifotrack-a03 (анхдагч: ${DEFAULT-VALUE})")
    String protocol = "teltonika";

    @Option(
        names = "--port",
        description =
            "Gateway порт (анхдагч: протоколынх — teltonika 5027, gt06 5023, wialon 5039)")
    int port = 0;

    @Option(
        names = {"-n", "--count"},
        description = "Төхөөрөмжийн тоо (анхдагч: ${DEFAULT-VALUE})")
    int count = 200;

    @Option(names = "--codec", description = "Teltonika: 8 | 8e (анхдагч: ${DEFAULT-VALUE})")
    String codec = "8";

    @Option(
        names = "--interval",
        defaultValue = "10s",
        description = "Бичлэгийн давтамж (анхдагч: ${DEFAULT-VALUE})")
    Duration interval = Duration.ofSeconds(10);

    @Option(
        names = "--duration",
        defaultValue = "0",
        description = "Үргэлжлэх хугацаа; 0 = Ctrl-C хүртэл (анхдагч: ${DEFAULT-VALUE})")
    Duration duration = Duration.ZERO;

    @Option(
        names = "--drain-timeout",
        defaultValue = "30s",
        description = "Хар хайрцаг хоослох дээд хугацаа (анхдагч: ${DEFAULT-VALUE})")
    Duration drainTimeout = Duration.ofSeconds(30);

    @Option(
        names = "--ramp",
        description = "Секундэд шинээр холбогдох төхөөрөмж (анхдагч: ${DEFAULT-VALUE})")
    int ramp = 2_000;

    @Option(
        names = "--source-ips",
        split = ",",
        description = "Эх IP-ууд (127.0.0.2,127.0.0.3…); IP тутамд ~28k холболт")
    List<InetAddress> sourceIps = new ArrayList<>();

    @Option(
        names = "--buffer",
        description = "Төхөөрөмжийн хар хайрцгийн багтаамж, бичлэг (анхдагч: ${DEFAULT-VALUE})")
    int buffer = 100_000;

    @Option(
        names = "--batch",
        description = "Нэг пакетын дээд бичлэг 1–255 (анхдагч: ${DEFAULT-VALUE})")
    int batch = 25;

    @Option(
        names = "--ack-timeout",
        defaultValue = "20s",
        description = "ACK хүлээх хугацаа (анхдагч: ${DEFAULT-VALUE})")
    Duration ackTimeout = Duration.ofSeconds(20);

    @Option(
        names = "--reconnect-min",
        defaultValue = "1s",
        description = "Дахин холбогдох анхны хүлээлт (анхдагч: ${DEFAULT-VALUE})")
    Duration reconnectMin = Duration.ofSeconds(1);

    @Option(
        names = "--reconnect-max",
        defaultValue = "60s",
        description = "Дахин холбогдох дээд хүлээлт (анхдагч: ${DEFAULT-VALUE})")
    Duration reconnectMax = Duration.ofSeconds(60);

    @Option(
        names = "--imei-base",
        description = "IMEI-ийн эхлэх serial (анхдагч: ${DEFAULT-VALUE})")
    long imeiBase = 100_000_000L;

    @Option(
        names = "--seed",
        description = "Санамсаргүй үүсгэгчийн seed (анхдагч: ${DEFAULT-VALUE})")
    long seed = 42;

    @Option(
        names = "--report-every",
        defaultValue = "5s",
        description = "Явцын мөрийн давтамж (анхдагч: ${DEFAULT-VALUE})")
    Duration reportEvery = Duration.ofSeconds(5);

    @Option(
        names = "--report",
        description = "Эцсийн JSON тайланг энэ файлд бичнэ (анхдагч: stdout)")
    @Nullable Path report;

    @Option(
        names = "--mode",
        description =
            "normal | blackbox | storm | late | malformed (анхдагч: ${DEFAULT-VALUE}). Дэлгэрэнгүй:"
                + " tools/simulator/CLAUDE.md")
    Scenario.Mode mode = Scenario.Mode.NORMAL;

    @Option(
        names = "--at",
        defaultValue = "10s",
        description = "blackbox/storm: тасралт болох мөч (анхдагч: ${DEFAULT-VALUE})")
    Duration at = Duration.ofSeconds(10);

    @Option(
        names = "--outage",
        defaultValue = "30s",
        description = "blackbox: сүлжээгүй байх хугацаа (анхдагч: ${DEFAULT-VALUE})")
    Duration outage = Duration.ofSeconds(30);

    @Option(
        names = "--share",
        description =
            "Хамрагдах хэсэг 0–1: blackbox/storm — төхөөрөмж (1), late — бичлэг (0.1), malformed —"
                + " пакет (0.01)")
    @Nullable Double share;

    @Option(
        names = "--late-by",
        defaultValue = "1h",
        description =
            "late: бичлэгийн цагийг хамгийн ихдээ хэдээр хоцроох (анхдагч: ${DEFAULT-VALUE})")
    Duration lateBy = Duration.ofHours(1);

    @Override
    public Integer call() throws Exception {
      Protocol p = resolveProtocol(protocol, codec);
      SimConfig config =
          new SimConfig(
              host,
              port == 0 ? p.defaultPort() : port,
              count,
              p,
              interval,
              duration,
              drainTimeout,
              ramp,
              sourceIps,
              buffer,
              batch,
              ackTimeout,
              reconnectMin,
              reconnectMax,
              imeiBase,
              seed,
              reportEvery,
              scenario());
      PrintStream log = new PrintStream(System.err, true, StandardCharsets.UTF_8);
      Simulation sim = new Simulation(config, log);
      CountDownLatch finished = new CountDownLatch(1);
      AtomicInteger exitCode = new AtomicInteger(EXIT_ERROR);
      Thread hook =
          new Thread(
              () -> {
                sim.requestStop();
                try {
                  if (finished.await(drainTimeout.toSeconds() + 30, TimeUnit.SECONDS)) {
                    // Ctrl-C: JVM 130-аар гарах байсныг хоосолсны дараах бодит дүнгээр солино —
                    // simulate.sh, CI тасалсан ч алдагдалгүй/алдагдалтайг ялгана.
                    Runtime.getRuntime().halt(exitCode.get());
                  }
                } catch (InterruptedException e) {
                  Thread.currentThread().interrupt();
                }
              },
              "simulator-shutdown");
      Runtime.getRuntime().addShutdownHook(hook);
      try {
        Report r = sim.run();
        write(r);
        log.println(
            r.lossless()
                ? "ДҮН: алдагдалгүй — үүссэн бүх бичлэг ACK авсан."
                : "ДҮН: АЛДАГДАЛТАЙ — хаягдсан "
                    + r.dropped()
                    + ", ACK-гүй үлдсэн "
                    + r.buffered());
        if (r.malformedAccepted() > 0) {
          log.printf(
              "ДҮН: GATEWAY CRC ЭВДЭРСЭН %d ПАКЕТЫГ БАТАЛГААЖУУЛСАН (%d илгээснээс)%n",
              r.malformedAccepted(), r.malformedSent());
        }
        // 4 нь 2-оос түрүүлнэ: эвдэрсэн пакет хүлээж авах нь gateway-ийн алдаа, алдагдал нь
        // түүний үр дагавар байж болно (ДҮН мөрөнд хоёулаа хэвлэгдэнэ).
        exitCode.set(
            r.malformedAccepted() > 0 ? EXIT_ACCEPTED_MALFORMED : !r.lossless() ? EXIT_LOSS : 0);
        return exitCode.get();
      } finally {
        finished.countDown();
        try {
          Runtime.getRuntime().removeShutdownHook(hook);
        } catch (IllegalStateException e) {
          // JVM аль хэдийн унтарч байна (Ctrl-C) — hook өөрөө дуусна.
        }
      }
    }

    private void write(Report r) throws IOException {
      Path path = report;
      if (path == null) {
        PrintStream out = new PrintStream(System.out, true, StandardCharsets.UTF_8);
        out.println(r.toJson());
      } else {
        Files.writeString(path, r.toJson() + "\n", StandardCharsets.UTF_8);
      }
    }

    Scenario scenario() {
      Double s = share;
      // --outage зөвхөн blackbox-д; storm тэр дороо дахин холбогдоно.
      Duration o = mode == Scenario.Mode.BLACKBOX ? outage : Duration.ZERO;
      return new Scenario(mode, at, o, s == null ? mode.defaultShare : s, lateBy);
    }

    static Protocol resolveProtocol(String name, String codec) {
      String c = codec.toLowerCase(Locale.ROOT);
      if (!c.equals("8") && !c.equals("8e")) {
        throw new IllegalArgumentException("--codec: 8 | 8e");
      }
      boolean teltonika = name.equalsIgnoreCase("teltonika");
      if (!teltonika && c.equals("8e")) {
        throw new IllegalArgumentException("--codec зөвхөн --protocol=teltonika-д");
      }
      return Protocols.byName(teltonika && c.equals("8e") ? "teltonika-8e" : name);
    }
  }

  @Command(
      name = "sink",
      mixinStandardHelpOptions = true,
      exitCodeOnInvalidInput = Main.EXIT_ERROR,
      description = "Туршилтын сервер: пакетыг шалгаж протоколын ACK буцаана (gateway биш).")
  static final class Sink implements Callable<Integer> {
    @Option(names = "--host", description = "Сонсох хаяг (анхдагч: ${DEFAULT-VALUE})")
    String host = "127.0.0.1";

    @Option(
        names = "--protocol",
        description = "all | teltonika | gt06 | wialon (анхдагч: ${DEFAULT-VALUE})")
    String protocol = "all";

    @Option(names = "--port", description = "Порт — зөвхөн нэг протоколд (анхдагч: протоколынх)")
    int port = 0;

    @Option(
        names = "--report-every",
        defaultValue = "5s",
        description = "Тоолуурыг хэвлэх давтамж (анхдагч: ${DEFAULT-VALUE})")
    Duration reportEvery = Duration.ofSeconds(5);

    @Override
    public Integer call() throws Exception {
      PrintStream log = new PrintStream(System.err, true, StandardCharsets.UTF_8);
      boolean all = protocol.equalsIgnoreCase("all");
      if (all && port != 0) {
        throw new IllegalArgumentException("--port зөвхөн нэг --protocol-д");
      }
      List<SinkServer> servers = new ArrayList<>();
      Runtime.getRuntime()
          .addShutdownHook(new Thread(() -> servers.forEach(SinkServer::close), "sink-shutdown"));
      for (String name : all ? Protocols.NAMES : List.of(protocol)) {
        Protocol p = Protocols.byName(name);
        SinkServer server = new SinkServer(host, port == 0 ? p.defaultPort() : port, p);
        servers.add(server);
        int bound = server.start();
        log.printf("Sink (%s) %s:%d дээр сонсож байна%n", p.name(), host, bound);
      }
      log.println("Ctrl-C — зогсоох");
      while (!Thread.currentThread().isInterrupted()) {
        Thread.sleep(reportEvery.toMillis());
        for (SinkServer s : servers) {
          log.println("sink " + s.protocol().name() + ": " + s.stats());
        }
      }
      return 0;
    }
  }

  /** {@code 500ms}, {@code 10s}, {@code 5m}, {@code 24h}, {@code 0}. */
  static final class DurationConverter implements ITypeConverter<Duration> {
    @Override
    public Duration convert(String value) {
      String v = value.trim().toLowerCase(Locale.ROOT);
      if (v.equals("0")) {
        return Duration.ZERO;
      }
      int split = 0;
      while (split < v.length() && Character.isDigit(v.charAt(split))) {
        split++;
      }
      if (split == 0 || split == v.length()) {
        throw new CommandLine.TypeConversionException(
            "Хугацаа: 500ms, 10s, 5m, 24h эсвэл 0 — '" + value + "'");
      }
      long n = Long.parseLong(v.substring(0, split));
      return switch (v.substring(split)) {
        case "ms" -> Duration.ofMillis(n);
        case "s" -> Duration.ofSeconds(n);
        case "m" -> Duration.ofMinutes(n);
        case "h" -> Duration.ofHours(n);
        default ->
            throw new CommandLine.TypeConversionException(
                "Хугацааны нэгж: ms, s, m, h — '" + value + "'");
      };
    }
  }
}
