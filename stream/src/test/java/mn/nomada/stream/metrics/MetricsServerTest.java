package mn.nomada.stream.metrics;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.stream.Stats;
import org.junit.jupiter.api.Test;

class MetricsServerTest {

  private static final HttpClient HTTP =
      HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

  @Test
  void exposesCumulativeBudgetBucketsPerSinkAndCounters() throws Exception {
    PrometheusMeterRegistry registry = MetricsServer.newRegistry("stream");
    Stats stats = new Stats();
    stats.bindTo(registry);
    stats.recordProcessLatency(200); // 450 мс-д багтсан
    stats.recordProcessLatency(700); // хэтэрсэн
    stats.recordLiveLatency(300);
    stats.recordRealtimeLatency(3000); // 2 сек-ээс ч хэтэрсэн
    stats.recordProcessLatency(-5); // цагийн зөрүү: 0 болно
    stats.forwarded.add(4);
    stats.quality(PositionQuality.POSITION_QUALITY_JUMP);

    try (MetricsServer server = MetricsServer.start(registry, "127.0.0.1", 0)) {
      HttpResponse<String> response = get(server, "GET");
      assertEquals(200, response.statusCode());
      String body = response.body();
      assertTrue(
          body.contains("stream_process_latency_seconds_bucket{service=\"stream\",le=\"0.45\"} 2"),
          body);
      assertTrue(body.contains("stream_process_latency_seconds_count{service=\"stream\"} 3"), body);
      assertTrue(
          body.contains(
              "stream_publish_latency_seconds_bucket{service=\"stream\",sink=\"valkey\",le=\"0.55\"}"
                  + " 1"),
          body);
      assertTrue(
          body.contains(
              "stream_publish_latency_seconds_bucket{service=\"stream\",sink=\"centrifugo\",le=\"2.0\"}"
                  + " 0"),
          body);
      assertTrue(body.contains("stream_forwarded_total{service=\"stream\"} 4.0"), body);
      assertTrue(
          body.contains("stream_position_quality_total{quality=\"jump\",service=\"stream\"} 1.0"),
          body);
    }
  }

  @Test
  void dropsPerPartitionAndPerTaskKafkaMeters() {
    PrometheusMeterRegistry registry = MetricsServer.newRegistry("stream");
    Gauge.builder("kafka.consumer.fetch.manager.records.lag", () -> 1)
        .tag("partition", "3")
        .register(registry);
    Gauge.builder("kafka.stream.task.process.rate", () -> 1)
        .tag("task-id", "0_1")
        .register(registry);
    Gauge.builder("kafka.consumer.fetch.manager.records.lag.max", () -> 7)
        .tag("client-id", "c")
        .register(registry);
    // Манай метрик partition шошготой байсан ч хасагдахгүй (зөвхөн kafka.*).
    Gauge.builder("stream.example", () -> 1).tag("partition", "1").register(registry);

    String body = registry.scrape();
    assertFalse(body.contains("partition=\"3\""), body);
    assertFalse(body.contains("task_id"), body);
    assertTrue(body.contains("kafka_consumer_fetch_manager_records_lag_max"), body);
    assertTrue(body.contains("stream_example"), body);
  }

  @Test
  void rejectsNonGet() throws Exception {
    try (MetricsServer server =
        MetricsServer.start(MetricsServer.newRegistry("stream"), "127.0.0.1", 0)) {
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
