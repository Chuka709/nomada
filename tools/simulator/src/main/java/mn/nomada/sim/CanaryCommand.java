package mn.nomada.sim;

import java.io.PrintStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Callable;
import mn.nomada.sim.canary.Canary;
import mn.nomada.sim.canary.CanaryDevice;
import mn.nomada.sim.canary.CanaryMetrics;
import mn.nomada.sim.canary.CanaryMetrics.Result;
import mn.nomada.sim.canary.StateApi;
import mn.nomada.sim.proto.Protocol;
import mn.nomada.sim.proto.Protocols;
import mn.nomada.sim.track.Imei;
import org.jspecify.annotations.Nullable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;

/**
 * Канар төхөөрөмж (docs/11 «Синтетик шалгалт»): {@code --interval} тутам нэг бичлэг илгээж ACK-ийг,
 * дараа нь нийтийн API-д харагдахыг шалгана. Нууцыг орчны хувьсагчаас: {@code CANARY_CLIENT_SECRET}
 * (client_credentials) эсвэл {@code CANARY_USERNAME} + {@code CANARY_PASSWORD} (local-ийн
 * password).
 */
@Command(
    name = "canary",
    mixinStandardHelpOptions = true,
    exitCodeOnInvalidInput = Main.EXIT_ERROR,
    description =
        "Канар төхөөрөмж: бичлэг → ACK → API-д харагдах. Prometheus /metrics (scripts/dev/canary.sh).")
final class CanaryCommand implements Callable<Integer> {
  /** {@code --count} шалгалтын аль нэг нь амжилтгүй. */
  static final int EXIT_CANARY_FAILED = 5;

  @Option(names = "--host", description = "Gateway хост (анхдагч: ${DEFAULT-VALUE})")
  String host = "127.0.0.1";

  @Option(names = "--port", description = "Gateway порт (анхдагч: протоколынх)")
  int port = 0;

  @Option(names = "--protocol", description = "ACK-тай протокол (анхдагч: ${DEFAULT-VALUE})")
  String protocol = "teltonika";

  @Option(names = "--imei", description = "Канарын IMEI (анхдагч: --imei-base-ийн эхнийх)")
  @Nullable String imei;

  @Option(
      names = "--imei-base",
      description = "Хиймэл IMEI-ийн serial (анхдагч: ${DEFAULT-VALUE} — симулятороос тусдаа)")
  long imeiBase = 990_000_000L;

  @Option(names = "--unit-id", required = true, description = "IMEI-ийн холбогдсон unit UUID")
  UUID unitId = new UUID(0, 0);

  @Option(names = "--api", description = "Нийтийн API (анхдагч: ${DEFAULT-VALUE})")
  URI api = URI.create("http://127.0.0.1:3100");

  @Option(names = "--token-url", description = "OIDC token endpoint (анхдагч: ${DEFAULT-VALUE})")
  URI tokenUrl = URI.create("http://localhost:8180/realms/gps/protocol/openid-connect/token");

  @Option(names = "--client-id", description = "OIDC client (анхдагч: ${DEFAULT-VALUE})")
  String clientId = "gps-dev-cli";

  @Option(names = "--lat", description = "Суурь өргөрөг (анхдагч: ${DEFAULT-VALUE})")
  double lat = 47.9184;

  @Option(names = "--lon", description = "Суурь уртраг (анхдагч: ${DEFAULT-VALUE})")
  double lon = 106.9176;

  @Option(
      names = "--interval",
      defaultValue = "30s",
      description = "Шалгалтын давтамж (анхдагч: ${DEFAULT-VALUE}, ≥ 2s)")
  Duration interval = Duration.ofSeconds(30);

  @Option(
      names = "--ack-timeout",
      defaultValue = "10s",
      description = "ACK хүлээх (анхдагч: ${DEFAULT-VALUE})")
  Duration ackTimeout = Duration.ofSeconds(10);

  @Option(
      names = "--visible-timeout",
      defaultValue = "20s",
      description = "Илгээснээс API-д харагдах дээд хугацаа (анхдагч: ${DEFAULT-VALUE})")
  Duration visibleTimeout = Duration.ofSeconds(20);

  @Option(names = "--count", description = "Шалгалтын тоо, 0 = зогсоох хүртэл (анхдагч: 0)")
  long count = 0;

  @Option(
      names = "--metrics-port",
      description = "/metrics порт, 0 = унтраах (анхдагч: ${DEFAULT-VALUE})")
  int metricsPort = 9402;

  @Option(names = "--metrics-host", description = "/metrics хаяг (анхдагч: ${DEFAULT-VALUE})")
  String metricsHost = "127.0.0.1";

  private final Map<String, String> env;

  CanaryCommand() {
    this(System.getenv());
  }

  CanaryCommand(Map<String, String> env) {
    this.env = env;
  }

  @Override
  public Integer call() throws Exception {
    if (interval.compareTo(Duration.ofSeconds(2)) < 0) {
      // Бичлэгийг төхөөрөмжийн цагийн секундээр таньдаг — нэг секундэд хоёр шалгалт байж болохгүй.
      throw new IllegalArgumentException("--interval ≥ 2s");
    }
    if (count < 0) {
      throw new IllegalArgumentException("--count ≥ 0");
    }
    PrintStream log = new PrintStream(System.err, true, StandardCharsets.UTF_8);
    Protocol p = Protocols.byName(protocol);
    String deviceImei = imei != null ? imei : Imei.of(imeiBase, 0);
    if (!Imei.isValid(deviceImei)) {
      throw new IllegalArgumentException("--imei буруу (15 орон + Luhn): " + deviceImei);
    }
    StateApi.Credentials credentials =
        new StateApi.Credentials(
            tokenUrl,
            clientId,
            env.get("CANARY_CLIENT_SECRET"),
            env.get("CANARY_USERNAME"),
            env.get("CANARY_PASSWORD"));
    HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    StateApi states = new StateApi(http, api, credentials, Duration.ofSeconds(10));

    int failed = 0;
    try (CanaryMetrics metrics = new CanaryMetrics();
        CanaryDevice device =
            new CanaryDevice(host, port == 0 ? p.defaultPort() : port, p, deviceImei, ackTimeout)) {
      if (metricsPort != 0) {
        int bound = metrics.start(metricsHost, metricsPort);
        log.printf("Канар /metrics: http://%s:%d/metrics%n", metricsHost, bound);
      }
      log.printf(
          "Канар: %s IMEI %s → unit %s, %s тутам; API %s%n",
          p.name(), deviceImei, unitId, interval, api);
      Canary canary =
          new Canary(
              device,
              states::state,
              unitId,
              lat,
              lon,
              visibleTimeout,
              Duration.ofMillis(500),
              Clock.systemUTC());
      for (long seq = 0; count == 0 || seq < count; seq++) {
        long started = System.nanoTime();
        Result r = canary.check(seq, metrics);
        if (r != Result.OK) {
          failed++;
        }
        String err = canary.lastError();
        log.printf(
            "%s канар #%d: %s%s%n",
            Instant.now(), seq, r.name().toLowerCase(Locale.ROOT), err == null ? "" : " — " + err);
        if (count != 0 && seq + 1 >= count) {
          break;
        }
        long sleepMs = interval.toMillis() - (System.nanoTime() - started) / 1_000_000L;
        if (sleepMs > 0) {
          Thread.sleep(sleepMs);
        }
      }
    }
    return failed == 0 ? 0 : EXIT_CANARY_FAILED;
  }
}
