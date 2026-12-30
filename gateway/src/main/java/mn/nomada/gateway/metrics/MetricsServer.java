package mn.nomada.gateway.metrics;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import io.micrometer.core.instrument.binder.jvm.ClassLoaderMetrics;
import io.micrometer.core.instrument.binder.jvm.JvmGcMetrics;
import io.micrometer.core.instrument.binder.jvm.JvmMemoryMetrics;
import io.micrometer.core.instrument.binder.jvm.JvmThreadMetrics;
import io.micrometer.core.instrument.binder.system.ProcessorMetrics;
import io.micrometer.core.instrument.binder.system.UptimeMetrics;
import io.micrometer.prometheusmetrics.PrometheusConfig;
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BooleanSupplier;

/**
 * Prometheus-ийн {@code GET /metrics} (docs/02 «Хяналт»). JDK-ийн HttpServer — Netty-ийн event
 * loop-оос тусдаа нэг thread дээр, scrape нь төхөөрөмжийн урсгалд нөлөөлөхгүй.
 */
public final class MetricsServer implements AutoCloseable {

  private static final String CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8";

  private final PrometheusMeterRegistry registry;
  private final JvmGcMetrics gc = new JvmGcMetrics();
  private final BooleanSupplier ready;
  private final HttpServer http;
  private final ExecutorService executor;

  private MetricsServer(
      PrometheusMeterRegistry registry,
      BooleanSupplier ready,
      HttpServer http,
      ExecutorService executor) {
    this.registry = registry;
    this.ready = ready;
    this.http = http;
    this.executor = executor;
  }

  /**
   * Registry-г JVM-ийн метриктэй үүсгэнэ. Нийтлэг шошгыг ({@code service} + {@code tags}: нэр,
   * утга, …) метрик бүртгэхээс өмнө тавина — дараа нь нэмсэн шошго өмнө бүртгэгдсэн метрикт
   * орохгүй.
   */
  public static PrometheusMeterRegistry newRegistry(String service, String... tags) {
    PrometheusMeterRegistry registry = new PrometheusMeterRegistry(PrometheusConfig.DEFAULT);
    registry.config().commonTags("service", service).commonTags(tags);
    new JvmMemoryMetrics().bindTo(registry);
    new JvmThreadMetrics().bindTo(registry);
    new ClassLoaderMetrics().bindTo(registry);
    new ProcessorMetrics().bindTo(registry);
    new UptimeMetrics().bindTo(registry);
    return registry;
  }

  /** {@code port == 0} бол санамсаргүй порт (тестэд); {@link #port()}-оор авна. */
  public static MetricsServer start(PrometheusMeterRegistry registry, String host, int port)
      throws IOException {
    return start(registry, host, port, () -> true);
  }

  /** {@code ready}: {@code GET /ready} → 200 эсвэл 503 (шинэ холболт хүлээн авах эсэх). */
  public static MetricsServer start(
      PrometheusMeterRegistry registry, String host, int port, BooleanSupplier ready)
      throws IOException {
    HttpServer http = HttpServer.create(new InetSocketAddress(host, port), 0);
    ExecutorService executor =
        Executors.newSingleThreadExecutor(r -> {
          Thread t = new Thread(r, "metrics-http");
          t.setDaemon(true);
          return t;
        });
    MetricsServer server = new MetricsServer(registry, ready, http, executor);
    server.gc.bindTo(registry);
    http.createContext("/metrics", server::scrape);
    http.createContext("/ready", server::readiness);
    http.setExecutor(executor);
    http.start();
    return server;
  }

  public int port() {
    return http.getAddress().getPort();
  }

  private void scrape(HttpExchange exchange) throws IOException {
    try (exchange) {
      if (!"GET".equals(exchange.getRequestMethod())) {
        exchange.sendResponseHeaders(405, -1);
        return;
      }
      byte[] body = registry.scrape().getBytes(StandardCharsets.UTF_8);
      exchange.getResponseHeaders().set("Content-Type", CONTENT_TYPE);
      exchange.sendResponseHeaders(200, body.length);
      try (OutputStream out = exchange.getResponseBody()) {
        out.write(body);
      }
    }
  }

  private void readiness(HttpExchange exchange) throws IOException {
    try (exchange) {
      exchange.sendResponseHeaders(ready.getAsBoolean() ? 200 : 503, -1);
    }
  }

  @Override
  public void close() {
    http.stop(0);
    executor.shutdownNow();
    gc.close();
  }
}
