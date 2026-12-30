package mn.nomada.gateway.metrics;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import mn.nomada.gateway.Stats;
import org.junit.jupiter.api.Test;

class MetricsServerTest {

  private static final HttpClient HTTP =
      HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

  @Test
  void exposesAckLatencyBudgetBucketCountersAndJvm() throws Exception {
    PrometheusMeterRegistry registry = MetricsServer.newRegistry("gateway");
    Stats stats = new Stats();
    stats.bindTo(registry);
    stats.recordAckLatency(TimeUnit.MILLISECONDS.toNanos(40));
    stats.recordAckLatency(TimeUnit.MILLISECONDS.toNanos(900));
    stats.frames.add(7);
    stats.connections.set(3);

    try (MetricsServer server = MetricsServer.start(registry, "127.0.0.1", 0)) {
      HttpResponse<String> response = get(server, "GET");
      assertEquals(200, response.statusCode());
      assertTrue(response.headers().firstValue("Content-Type").orElse("").startsWith("text/plain"));
      String body = response.body();
      // docs/15-ын төсөв 150 мс: нэг нь багтсан, нөгөө нь хэтэрсэн.
      assertTrue(
          body.contains("gateway_ack_latency_seconds_bucket{service=\"gateway\",le=\"0.15\"} 1"),
          body);
      assertTrue(body.contains("gateway_ack_latency_seconds_count{service=\"gateway\"} 2"), body);
      assertTrue(body.contains("gateway_frames_total{service=\"gateway\"} 7.0"), body);
      assertTrue(body.contains("gateway_connections{service=\"gateway\"} 3.0"), body);
      assertTrue(body.contains("jvm_memory_used_bytes"), body);
      assertTrue(body.contains("jvm_gc_memory_allocated_bytes_total"), body);
    }
  }

  @Test
  void readyFollowsTheGateway() throws Exception {
    AtomicBoolean ready = new AtomicBoolean();
    try (MetricsServer server =
        MetricsServer.start(MetricsServer.newRegistry("gateway"), "127.0.0.1", 0, ready::get)) {
      assertEquals(503, readiness(server));
      ready.set(true);
      assertEquals(200, readiness(server));
    }
  }

  private static int readiness(MetricsServer server) throws Exception {
    return HTTP.send(
            HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + server.port() + "/ready"))
                .timeout(Duration.ofSeconds(5))
                .build(),
            HttpResponse.BodyHandlers.discarding())
        .statusCode();
  }

  @Test
  void rejectsNonGet() throws Exception {
    try (MetricsServer server =
        MetricsServer.start(MetricsServer.newRegistry("gateway"), "127.0.0.1", 0)) {
      assertEquals(405, get(server, "POST").statusCode());
    }
  }

  private static HttpResponse<String> get(MetricsServer server, String method) throws Exception {
    HttpRequest request =
        HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + server.port() + "/metrics"))
            .timeout(Duration.ofSeconds(5))
            .method(method, HttpRequest.BodyPublishers.noBody())
            .build();
    return HTTP.send(request, HttpResponse.BodyHandlers.ofString());
  }
}
