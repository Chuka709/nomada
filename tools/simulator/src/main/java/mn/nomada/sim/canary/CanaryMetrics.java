package mn.nomada.sim.canary;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.EnumMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;
import org.jspecify.annotations.Nullable;

/**
 * Канарын Prometheus метрик (текст формат; хамаарал нэмэхгүй — цөөн series). Анхааруулга: {@code
 * time() - canary_last_success_timestamp_seconds > 120} (docs/11 «Синтетик шалгалт»).
 */
public final class CanaryMetrics implements AutoCloseable {
  /** Нэг шалгалтын үр дүн. */
  public enum Result {
    /** ACK ирж, API-д харагдсан. */
    OK,
    /** Gateway хугацаандаа ACK буцаасангүй. */
    ACK_TIMEOUT,
    /** Gateway руу холбогдож/бичиж чадсангүй, эсвэл нэвтрэлт татгалзсан. */
    GATEWAY_ERROR,
    /** ACK ирсэн ч API-д хугацаандаа харагдсангүй (stream, Valkey г.м.). */
    NOT_VISIBLE,
    /** API эсвэл OIDC алдаа буцаасан. */
    API_ERROR;

    String label() {
      return name().toLowerCase(Locale.ROOT);
    }
  }

  private final Map<Result, AtomicLong> counts = new EnumMap<>(Result.class);
  private volatile double ackSeconds = Double.NaN;
  private volatile double e2eSeconds = Double.NaN;
  private volatile double lastSuccessEpochSeconds = Double.NaN;
  private @Nullable HttpServer server;
  private @Nullable ExecutorService executor;

  public CanaryMetrics() {
    for (Result r : Result.values()) {
      counts.put(r, new AtomicLong());
    }
  }

  public void record(Result result, double ackSec, double e2eSec, double nowEpochSec) {
    AtomicLong c = counts.get(result);
    if (c != null) {
      c.incrementAndGet();
    }
    if (!Double.isNaN(ackSec)) {
      ackSeconds = ackSec;
    }
    if (result == Result.OK) {
      e2eSeconds = e2eSec;
      lastSuccessEpochSeconds = nowEpochSec;
    }
  }

  public long count(Result result) {
    AtomicLong c = counts.get(result);
    return c == null ? 0 : c.get();
  }

  /** Prometheus text exposition 0.0.4. */
  public String render() {
    StringBuilder b = new StringBuilder(1024);
    b.append("# HELP canary_checks_total Канар шалгалтууд, үр дүнгээр.\n");
    b.append("# TYPE canary_checks_total counter\n");
    for (Result r : Result.values()) {
      b.append("canary_checks_total{result=\"")
          .append(r.label())
          .append("\"} ")
          .append(count(r))
          .append('\n');
    }
    gauge(b, "canary_ack_latency_seconds", "Сүүлийн шалгалтын илгээснээс ACK хүртэл.", ackSeconds);
    gauge(
        b,
        "canary_e2e_latency_seconds",
        "Сүүлийн амжилттай шалгалтын илгээснээс API-д харагдах хүртэл (0.5 сек алхамтай).",
        e2eSeconds);
    gauge(
        b,
        "canary_last_success_timestamp_seconds",
        "Сүүлийн амжилттай шалгалтын цаг (Unix).",
        lastSuccessEpochSeconds);
    return b.toString();
  }

  private static void gauge(StringBuilder b, String name, String help, double value) {
    b.append("# HELP ").append(name).append(' ').append(help).append('\n');
    b.append("# TYPE ").append(name).append(" gauge\n");
    b.append(name).append(' ').append(Double.isNaN(value) ? "NaN" : Double.toString(value));
    b.append('\n');
  }

  /** {@code GET /metrics}; {@code port} 0 бол чөлөөт порт. Сонссон портыг буцаана. */
  public int start(String host, int port) throws IOException {
    HttpServer s = HttpServer.create(new InetSocketAddress(host, port), 0);
    ExecutorService ex =
        Executors.newSingleThreadExecutor(r -> {
          Thread t = new Thread(r, "canary-metrics");
          t.setDaemon(true);
          return t;
        });
    s.setExecutor(ex);
    s.createContext(
        "/metrics",
        x -> {
          try (x) {
            if (!"GET".equals(x.getRequestMethod())) {
              x.sendResponseHeaders(405, -1);
              return;
            }
            byte[] body = render().getBytes(StandardCharsets.UTF_8);
            x.getResponseHeaders().set("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
            x.sendResponseHeaders(200, body.length);
            try (OutputStream os = x.getResponseBody()) {
              os.write(body);
            }
          }
        });
    s.start();
    server = s;
    executor = ex;
    return s.getAddress().getPort();
  }

  @Override
  public void close() {
    HttpServer s = server;
    if (s != null) {
      s.stop(0);
    }
    ExecutorService ex = executor;
    if (ex != null) {
      ex.shutdownNow();
    }
  }
}
