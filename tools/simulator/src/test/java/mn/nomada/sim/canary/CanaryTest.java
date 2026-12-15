package mn.nomada.sim.canary;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import mn.nomada.sim.canary.CanaryMetrics.Result;
import mn.nomada.sim.proto.Protocols;
import mn.nomada.sim.sink.SinkServer;
import mn.nomada.sim.track.Imei;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

class CanaryTest {
  private static final UUID UNIT = UUID.fromString("019b76e9-ea40-7ea1-8569-05cf5691a6ff");
  private static final Instant NOW = Instant.parse("2026-12-16T03:00:07.400Z");
  private final List<AutoCloseable> closers = new ArrayList<>();

  @AfterEach
  void close() throws Exception {
    for (AutoCloseable c : closers) {
      c.close();
    }
  }

  private CanaryDevice device() throws InterruptedException {
    SinkServer sink = new SinkServer("127.0.0.1", 0, Protocols.byName("teltonika"));
    closers.add(sink);
    int port = sink.start();
    CanaryDevice d =
        new CanaryDevice(
            "127.0.0.1",
            port,
            Protocols.byName("teltonika"),
            Imei.of(990_000_000L, 0),
            Duration.ofSeconds(5));
    closers.add(d);
    return d;
  }

  private static Canary canary(CanaryDevice d, Canary.StateSource states, Duration visible) {
    return new Canary(
        d,
        states,
        UNIT,
        47.9184,
        106.9176,
        visible,
        Duration.ofMillis(20),
        Clock.fixed(NOW, ZoneOffset.UTC));
  }

  @Test
  void okWhenOwnRecordBecomesVisible() throws Exception {
    AtomicInteger polls = new AtomicInteger();
    // Эхний 2 удаа хуучин төлөв (өөр төхөөрөмжийн, ижил секунд), дараа нь канарынх.
    Canary.StateSource states =
        unit -> {
          assertEquals(UNIT, unit);
          int n = polls.incrementAndGet();
          double offset = 3 * Canary.STEP_DEG;
          return n <= 2
              ? new StateApi.State(Instant.parse("2026-12-16T03:00:07Z"), 47.9, 106.9)
              : new StateApi.State(
                  Instant.parse("2026-12-16T03:00:07Z"), 47.9184 + offset, 106.9176 + offset);
        };
    CanaryMetrics metrics = new CanaryMetrics();
    Canary c = canary(device(), states, Duration.ofSeconds(5));

    assertEquals(Result.OK, c.check(3, metrics));
    // Холболтыг дахин ашиглана (нэвтрэлт дахин хийгдэхгүй).
    assertEquals(Result.OK, c.check(3, metrics));
    assertEquals(2, metrics.count(Result.OK));
    String text = metrics.render();
    assertTrue(text.contains("canary_checks_total{result=\"ok\"} 2"), text);
    assertTrue(
        text.contains("canary_last_success_timestamp_seconds " + NOW.toEpochMilli() / 1000.0),
        text);
    assertTrue(!text.contains("canary_e2e_latency_seconds NaN"), text);
  }

  @Test
  void notVisibleWhenApiShowsOlderRecord() throws Exception {
    Canary.StateSource states =
        unit -> new StateApi.State(Instant.parse("2026-12-16T03:00:06Z"), 47.9184, 106.9176);
    CanaryMetrics metrics = new CanaryMetrics();
    Canary c = canary(device(), states, Duration.ofMillis(200));

    assertEquals(Result.NOT_VISIBLE, c.check(0, metrics));
    assertTrue(metrics.render().contains("canary_last_success_timestamp_seconds NaN"));
  }

  @Test
  void apiErrorWhenLastPollFailed() throws Exception {
    Canary.StateSource states =
        unit -> {
          throw new IOException("/v1/states HTTP 503");
        };
    CanaryMetrics metrics = new CanaryMetrics();
    Canary c = canary(device(), states, Duration.ofMillis(200));

    assertEquals(Result.API_ERROR, c.check(0, metrics));
    assertEquals("/v1/states HTTP 503", c.lastError());
  }

  @Test
  void gatewayErrorWhenNothingListens() throws Exception {
    CanaryDevice d =
        new CanaryDevice(
            "127.0.0.1",
            1, // хэн ч сонсохгүй
            Protocols.byName("teltonika"),
            Imei.of(990_000_000L, 0),
            Duration.ofSeconds(1));
    closers.add(d);
    CanaryMetrics metrics = new CanaryMetrics();
    Canary c = canary(d, unit -> null, Duration.ofMillis(200));

    assertEquals(Result.GATEWAY_ERROR, c.check(0, metrics));
    assertEquals(1, metrics.count(Result.GATEWAY_ERROR));
  }

  @Test
  void stateApiPagesAndRefreshesTokenOn401() throws Exception {
    AtomicInteger tokens = new AtomicInteger();
    AtomicInteger statesCalls = new AtomicInteger();
    AtomicReference<String> form = new AtomicReference<>("");
    HttpServer server =
        HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    closers.add(() -> server.stop(0));
    server.createContext(
        "/token",
        x -> {
          form.set(new String(x.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
          respond(
              x,
              200,
              "{\"access_token\":\"t" + tokens.incrementAndGet() + "\",\"expires_in\":300}");
        });
    server.createContext(
        "/v1/states",
        x -> {
          int call = statesCalls.incrementAndGet();
          String auth = x.getRequestHeaders().getFirst("Authorization");
          String query = x.getRequestURI().getQuery();
          if (call == 1) {
            respond(x, 401, "{}"); // эхний token хүчингүй
          } else if (!"Bearer t2".equals(auth)) {
            respond(x, 500, "{}");
          } else if (!query.contains("after=")) {
            respond(
                x,
                200,
                "{\"data\":[{\"unit_id\":\"00000000-0000-0000-0000-000000000001\",\"connection\":{\"status\":\"online\"}}],"
                    + "\"next_cursor\":\"c1\"}");
          } else {
            respond(
                x,
                200,
                "{\"data\":[{\"unit_id\":\""
                    + UNIT
                    + "\",\"device_time\":\"2026-12-16T03:00:07Z\",\"position\":{\"lat\":47.5,\"lon\":106.5,\"valid\":true},"
                    + "\"connection\":{\"status\":\"online\"}}],\"next_cursor\":null}");
          }
        });
    server.start();
    String base = "http://127.0.0.1:" + server.getAddress().getPort();
    StateApi api =
        new StateApi(
            HttpClient.newHttpClient(),
            URI.create(base),
            new StateApi.Credentials(URI.create(base + "/token"), "cli", null, "u@x", "p w"),
            Duration.ofSeconds(5));

    StateApi.State s = api.state(UNIT);

    assertEquals(new StateApi.State(Instant.parse("2026-12-16T03:00:07Z"), 47.5, 106.5), s);
    assertEquals(2, tokens.get());
    assertTrue(form.get().contains("grant_type=password"), form.get());
    assertTrue(form.get().contains("password=p+w"), form.get());
  }

  @Test
  void metricsEndpoint() throws Exception {
    CanaryMetrics metrics = new CanaryMetrics();
    closers.add(metrics);
    metrics.record(Result.NOT_VISIBLE, 0.012, Double.NaN, 1.0);
    int port = metrics.start("127.0.0.1", 0);
    var resp =
        HttpClient.newHttpClient()
            .send(
                java.net.http.HttpRequest.newBuilder(
                        URI.create("http://127.0.0.1:" + port + "/metrics"))
                    .build(),
                java.net.http.HttpResponse.BodyHandlers.ofString());
    assertEquals(200, resp.statusCode());
    assertTrue(resp.body().contains("canary_checks_total{result=\"not_visible\"} 1"), resp.body());
    assertTrue(resp.body().contains("canary_ack_latency_seconds 0.012"), resp.body());
  }

  private static void respond(com.sun.net.httpserver.HttpExchange x, int code, String body)
      throws IOException {
    byte[] b = body.getBytes(StandardCharsets.UTF_8);
    x.getResponseHeaders().set("Content-Type", "application/json");
    x.sendResponseHeaders(code, b.length);
    try (OutputStream os = x.getResponseBody()) {
      os.write(b);
    }
    x.close();
  }
}
