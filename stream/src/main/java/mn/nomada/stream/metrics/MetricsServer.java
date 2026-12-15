package mn.nomada.stream.metrics;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import io.micrometer.core.instrument.Meter;
import io.micrometer.core.instrument.binder.jvm.ClassLoaderMetrics;
import io.micrometer.core.instrument.binder.jvm.JvmGcMetrics;
import io.micrometer.core.instrument.binder.jvm.JvmMemoryMetrics;
import io.micrometer.core.instrument.binder.jvm.JvmThreadMetrics;
import io.micrometer.core.instrument.binder.system.ProcessorMetrics;
import io.micrometer.core.instrument.binder.system.UptimeMetrics;
import io.micrometer.core.instrument.config.MeterFilter;
import io.micrometer.prometheusmetrics.PrometheusConfig;
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Prometheus-ийн {@code GET /metrics} (docs/02 «Хяналт»). gateway/-ийн ижил нэртэй класстай ижил
 * (тусдаа Gradle төсөл).
 */
public final class MetricsServer implements AutoCloseable {

  private static final String CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8";

  /**
   * Kafka-гийн partition/task/processor-node бүрийн метрик: 64 partition × topic × sub-topology-оор
   * олон мянган series болно. Client болон thread түвшнийх (records-lag-max, commit-rate г.м.)
   * хангалттай; partition бүрийн lag-ийг Kafka exporter/consumer group-оос авна.
   */
  private static final Set<String> HIGH_CARDINALITY_TAGS =
      Set.of("partition", "task-id", "task.id", "processor-node-id", "processor.node.id");

  private final PrometheusMeterRegistry registry;
  private final JvmGcMetrics gc = new JvmGcMetrics();
  private final HttpServer http;
  private final ExecutorService executor;

  private MetricsServer(
      PrometheusMeterRegistry registry, HttpServer http, ExecutorService executor) {
    this.registry = registry;
    this.http = http;
    this.executor = executor;
  }

  /** Registry-г JVM-ийн метриктэй үүсгэнэ ({@code service} шошготой). */
  public static PrometheusMeterRegistry newRegistry(String service) {
    PrometheusMeterRegistry registry = new PrometheusMeterRegistry(PrometheusConfig.DEFAULT);
    registry.config().commonTags("service", service).meterFilter(highCardinalityFilter());
    new JvmMemoryMetrics().bindTo(registry);
    new JvmThreadMetrics().bindTo(registry);
    new ClassLoaderMetrics().bindTo(registry);
    new ProcessorMetrics().bindTo(registry);
    new UptimeMetrics().bindTo(registry);
    return registry;
  }

  static MeterFilter highCardinalityFilter() {
    return MeterFilter.deny((Meter.Id id) ->
        id.getName().startsWith("kafka.")
            && id.getTags().stream().anyMatch(t -> HIGH_CARDINALITY_TAGS.contains(t.getKey())));
  }

  /** {@code port == 0} бол санамсаргүй порт (тестэд); {@link #port()}-оор авна. */
  public static MetricsServer start(PrometheusMeterRegistry registry, String host, int port)
      throws IOException {
    HttpServer http = HttpServer.create(new InetSocketAddress(host, port), 0);
    ExecutorService executor =
        Executors.newSingleThreadExecutor(r -> {
          Thread t = new Thread(r, "metrics-http");
          t.setDaemon(true);
          return t;
        });
    MetricsServer server = new MetricsServer(registry, http, executor);
    server.gc.bindTo(registry);
    http.createContext("/metrics", server::scrape);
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

  @Override
  public void close() {
    http.stop(0);
    executor.shutdownNow();
    gc.close();
  }
}
