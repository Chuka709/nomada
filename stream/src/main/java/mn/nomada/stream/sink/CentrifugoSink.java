package mn.nomada.stream.sink;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.google.protobuf.InvalidProtocolBufferException;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.Records;
import mn.nomada.stream.Stats;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * {@code telemetry.clean} → Centrifugo: tenant-ийн {@code units:<tenant>} суваг руу бодит цагийн
 * байршил (docs/02 5-р алхам, docs/15 {@code publish_latency}).
 *
 * <ul>
 *   <li>Зөвхөн чанар OK байршил; багц дотор unit бүрийн хамгийн шинэ ({@code device_time}) нэг цэг.
 *   <li>Tenant бүрд нэг publication: {@code {"positions":[{unit_id, lat, lon, …}]}} (≤ {@link
 *       #MAX_PER_MESSAGE}); бүх tenant-ийг нэг HTTP {@code /api/batch} дуудлагаар.
 *   <li>{@code server_time} нь {@code maxAge}-ээс хуучин цэгийг алгасна: Centrifugo/sink сэргэсний
 *       дараа хуримтлагдсан түүхийг дахин тархаахгүй — клиент эхний төлөвийг Valkey-ээс авна, хар
 *       хайрцгийн хуучин цэг газрын зургийн «одоо»-д хамаарахгүй.
 * </ul>
 *
 * Сүлжээ, timeout, HTTP ≠ 200 — шидэж, бүх багцыг дахин (at-least-once; клиент unit бүрийн {@code
 * device_time}-аар хуучныг үл тооно). Нэг командын алдаа (суваг, namespace) — лог, тоолуур, дахин
 * оролдохгүй (partition түгжигдэхгүй).
 */
public final class CentrifugoSink implements BatchingConsumer.Handler {

  private static final Logger LOG = LoggerFactory.getLogger(CentrifugoSink.class);
  private static final ObjectMapper JSON = new ObjectMapper();

  /** Centrifugo-гийн нэг мессежийн хэмжээг (~200 байт × 500 ≈ 100 КБ) хязгаарлана. */
  static final int MAX_PER_MESSAGE = 500;

  public static final String NAMESPACE = "units";

  private final HttpClient http;
  private final URI uri;
  private final String apiKey;
  private final Duration timeout;
  private final Duration maxAge;
  private final Clock clock;
  private final Stats stats;

  public CentrifugoSink(
      String baseUrl, String apiKey, Duration timeout, Duration maxAge, Clock clock, Stats stats) {
    this.http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();
    this.uri = URI.create(baseUrl.replaceAll("/+$", "") + "/api/batch");
    this.apiKey = apiKey;
    this.timeout = timeout;
    this.maxAge = maxAge;
    this.clock = clock;
    this.stats = stats;
  }

  /** Tenant-ийн суваг. Клиент энд зөвхөн JWT-д заасан бол нэвтэрнэ (docs/05). */
  public static String channel(String tenant) {
    return NAMESPACE + ":" + tenant;
  }

  @Override
  public void handle(List<ConsumerRecord<String, byte[]>> batch) throws Exception {
    long now = clock.millis();
    long oldest = now - maxAge.toMillis();
    // tenant → (unit → хамгийн шинэ бичлэг); оролтын дараалал хадгалагдана.
    Map<String, Map<String, TelemetryRecord>> latest = new LinkedHashMap<>();
    int old = 0;
    for (ConsumerRecord<String, byte[]> record : batch) {
      TelemetryRecord r = parse(record.value());
      if (r == null
          || r.getQuality() != PositionQuality.POSITION_QUALITY_OK
          || r.getUnitId().isEmpty()
          || !validTenant(r.getTenantId())) {
        continue;
      }
      if (Records.instant(r.getServerTime()).toEpochMilli() < oldest) {
        old++;
        continue;
      }
      latest
          .computeIfAbsent(r.getTenantId(), t -> new LinkedHashMap<>())
          .merge(
              r.getUnitId(),
              r,
              (a, b) -> Records.effectiveTime(b).isAfter(Records.effectiveTime(a)) ? b : a);
    }
    stats.rtOld.add(old);
    if (latest.isEmpty()) {
      return;
    }

    ObjectNode body = JSON.createObjectNode();
    ArrayNode commands = body.putArray("commands");
    List<TelemetryRecord> published = new ArrayList<>();
    for (Map.Entry<String, Map<String, TelemetryRecord>> tenant : latest.entrySet()) {
      List<TelemetryRecord> units = new ArrayList<>(tenant.getValue().values());
      for (int from = 0; from < units.size(); from += MAX_PER_MESSAGE) {
        ObjectNode publish = commands.addObject().putObject("publish");
        publish.put("channel", channel(tenant.getKey()));
        ArrayNode positions = publish.putObject("data").putArray("positions");
        for (TelemetryRecord r :
            units.subList(from, Math.min(units.size(), from + MAX_PER_MESSAGE))) {
          ObjectNode node = ValkeySink.positionNode(r);
          node.put("unit_id", r.getUnitId());
          positions.add(node);
          published.add(r);
        }
      }
    }
    body.put("parallel", true);

    JsonNode replies = send(JSON.writeValueAsBytes(body)).path("replies");
    int errors = 0;
    String firstError = "";
    for (JsonNode reply : replies) {
      JsonNode error = reply.get("error");
      if (error != null) {
        if (errors++ == 0) {
          firstError = error.toString();
        }
      }
    }
    if (errors > 0) {
      LOG.warn("centrifugo: {}/{} publish татгалзагдлаа: {}", errors, commands.size(), firstError);
    }
    stats.rtErrors.add(errors);
    stats.rtMessages.add(commands.size() - errors);
    stats.rtPositions.add(published.size());
    long sent = clock.millis();
    for (TelemetryRecord r : published) {
      stats.recordRealtimeLatency(sent - Records.instant(r.getServerTime()).toEpochMilli());
    }
  }

  private JsonNode send(byte[] body) throws IOException, InterruptedException {
    HttpRequest request =
        HttpRequest.newBuilder(uri)
            .timeout(timeout)
            .header("X-API-Key", apiKey)
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofByteArray(body))
            .build();
    HttpResponse<String> response =
        http.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
    if (response.statusCode() != 200) {
      String text = response.body();
      throw new IOException(
          "Centrifugo HTTP "
              + response.statusCode()
              + ": "
              + text.substring(0, Math.min(text.length(), 300)).strip());
    }
    return JSON.readTree(response.body());
  }

  /** Сувгийн нэрэнд зөвхөн UUID (tenant_id нь registry-ээс; өөр тэмдэгт сувгийг эвдэнэ). */
  static boolean validTenant(String tenant) {
    if (tenant.length() != 36) {
      return false;
    }
    try {
      return UUID.fromString(tenant).toString().equalsIgnoreCase(tenant);
    } catch (IllegalArgumentException e) {
      return false;
    }
  }

  private static @Nullable TelemetryRecord parse(byte @Nullable [] value) {
    if (value == null) {
      return null;
    }
    try {
      return TelemetryRecord.parseFrom(value);
    } catch (InvalidProtocolBufferException e) {
      return null;
    }
  }
}
