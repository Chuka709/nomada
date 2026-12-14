package mn.nomada.stream.sink;

import static mn.nomada.stream.TestRecords.T0;
import static mn.nomada.stream.TestRecords.TENANT;
import static mn.nomada.stream.TestRecords.at;
import static org.junit.jupiter.api.Assertions.assertEquals;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Clock;
import java.time.Duration;
import java.time.ZoneOffset;
import java.util.List;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.Stats;
import mn.nomada.stream.TestRecords;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.MountableFile;

/**
 * Жинхэнэ Centrifugo (infra/local/compose.yaml-ийн хувилбар ба {@code infra/local/centrifugo/
 * config.json}): HTTP batch API, {@code units} namespace, history.
 */
@Testcontainers(disabledWithoutDocker = true)
class CentrifugoIntegrationTest {

  private static final String API_KEY = "local_api_key";

  @Container
  static final GenericContainer<?> CENTRIFUGO =
      new GenericContainer<>("centrifugo/centrifugo:v6.10.5")
          .withCopyFileToContainer(
              MountableFile.forHostPath("../infra/local/centrifugo/config.json"),
              "/centrifugo/config.json")
          .withCommand("centrifugo", "--config", "/centrifugo/config.json")
          .withExposedPorts(8000)
          // /health анхдагчаар унтраалттай (config-д health.enabled) — лог мөрөөр хүлээнэ.
          .waitingFor(Wait.forLogMessage(".*serving websocket, api.*", 1))
          .withStartupTimeout(Duration.ofMinutes(2));

  private static final ObjectMapper JSON = new ObjectMapper();

  private static String url() {
    return "http://" + CENTRIFUGO.getHost() + ":" + CENTRIFUGO.getMappedPort(8000);
  }

  private static JsonNode api(String method, String body) throws Exception {
    HttpRequest request =
        HttpRequest.newBuilder(URI.create(url() + "/api/" + method))
            .timeout(Duration.ofSeconds(10))
            .header("X-API-Key", API_KEY)
            .POST(HttpRequest.BodyPublishers.ofString(body))
            .build();
    HttpResponse<String> response =
        HttpClient.newHttpClient().send(request, HttpResponse.BodyHandlers.ofString());
    assertEquals(200, response.statusCode(), response.body());
    return JSON.readTree(response.body());
  }

  @Test
  void publishesToTenantChannel() throws Exception {
    Stats stats = new Stats();
    CentrifugoSink sink =
        new CentrifugoSink(
            url(),
            API_KEY,
            Duration.ofSeconds(5),
            Duration.ofSeconds(30),
            Clock.fixed(T0.plusSeconds(10), ZoneOffset.UTC),
            stats);
    TelemetryRecord older =
        at(1, 47.91, 106.91).setQuality(PositionQuality.POSITION_QUALITY_OK).build();
    TelemetryRecord newer =
        at(2, 47.92, 106.92).setQuality(PositionQuality.POSITION_QUALITY_OK).build();
    sink.handle(
        List.of(
            new ConsumerRecord<>("telemetry.clean", 0, 0, TestRecords.UNIT, older.toByteArray()),
            new ConsumerRecord<>("telemetry.clean", 0, 1, TestRecords.UNIT, newer.toByteArray())));
    assertEquals(0, stats.rtErrors.sum());
    assertEquals(1, stats.rtMessages.sum());

    JsonNode publications =
        api("history", "{\"channel\":\"" + CentrifugoSink.channel(TENANT) + "\",\"limit\":10}")
            .path("result")
            .path("publications");
    assertEquals(1, publications.size());
    JsonNode positions = publications.get(0).path("data").path("positions");
    assertEquals(1, positions.size());
    assertEquals(TestRecords.UNIT, positions.get(0).path("unit_id").asText());
    assertEquals(47.92, positions.get(0).path("lat").asDouble(), 1e-9);
  }
}
