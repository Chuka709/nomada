package mn.nomada.sim.canary;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * Машины төлөвийг нийтийн API-гаар ({@code GET /v1/states}) уншина — хэрэглэгчийн харах замаар
 * (ACL, Valkey, API бүгд орно). Token-ийг OIDC-ээс авч хугацаа дуусахаас өмнө шинэчилнэ.
 */
public final class StateApi {
  /** Төлөвийн канарт хэрэгтэй хэсэг. */
  public record State(Instant deviceTime, double lat, double lon) {}

  /**
   * OIDC token авах тохиргоо: {@code clientSecret} байвал client_credentials, эс бөгөөс password.
   */
  public record Credentials(
      URI tokenUrl,
      String clientId,
      @Nullable String clientSecret,
      @Nullable String username,
      @Nullable String password) {
    public Credentials {
      if (clientSecret == null && (username == null || password == null)) {
        throw new IllegalArgumentException(
            "CANARY_CLIENT_SECRET эсвэл CANARY_USERNAME + CANARY_PASSWORD хэрэгтэй");
      }
    }

    /** Нууцыг лог, алдааны мессежид гаргахгүй. */
    @Override
    public String toString() {
      return "Credentials[" + tokenUrl + ", " + clientId + ", user=" + username + "]";
    }
  }

  private static final ObjectMapper JSON = new ObjectMapper();
  private static final int PAGE = 1000;
  private static final int MAX_PAGES = 100;

  private final HttpClient http;
  private final URI api;
  private final Credentials credentials;
  private final Duration timeout;
  private @Nullable String token;
  private long tokenValidUntilNanos;

  public StateApi(HttpClient http, URI api, Credentials credentials, Duration timeout) {
    this.http = http;
    this.api = api;
    this.credentials = credentials;
    this.timeout = timeout;
  }

  /** {@code unitId}-ийн төлөв; машин харагдахгүй эсвэл байршилгүй бол {@code null}. */
  public @Nullable State state(UUID unitId) throws IOException, InterruptedException {
    String id = unitId.toString();
    String cursor = null;
    for (int page = 0; page < MAX_PAGES; page++) {
      JsonNode body = getStates(cursor, true);
      for (JsonNode s : body.path("data")) {
        if (id.equals(s.path("unit_id").asText())) {
          return parse(s);
        }
      }
      JsonNode next = body.path("next_cursor");
      if (!next.isTextual()) {
        return null;
      }
      cursor = next.asText();
    }
    throw new IOException("/v1/states: " + MAX_PAGES + " хуудаснаас олдсонгүй");
  }

  private static @Nullable State parse(JsonNode s) {
    JsonNode time = s.path("device_time");
    JsonNode pos = s.path("position");
    if (!time.isTextual() || !pos.isObject()) {
      return null;
    }
    return new State(
        Instant.parse(time.asText()), pos.path("lat").asDouble(), pos.path("lon").asDouble());
  }

  private JsonNode getStates(@Nullable String cursor, boolean retryOn401)
      throws IOException, InterruptedException {
    String query =
        "limit="
            + PAGE
            + (cursor == null ? "" : "&after=" + URLEncoder.encode(cursor, StandardCharsets.UTF_8));
    HttpRequest req =
        HttpRequest.newBuilder(api.resolve("/v1/states?" + query))
            .timeout(timeout)
            .header("Authorization", "Bearer " + token())
            .header("Accept", "application/json")
            .GET()
            .build();
    HttpResponse<String> resp = http.send(req, HttpResponse.BodyHandlers.ofString());
    if (resp.statusCode() == 401 && retryOn401) {
      token = null; // хүчингүй болсон (Keycloak дахин асаасан г.м.) — нэг удаа шинээр авна
      return getStates(cursor, false);
    }
    if (resp.statusCode() != 200) {
      throw new IOException("/v1/states HTTP " + resp.statusCode());
    }
    return JSON.readTree(resp.body());
  }

  private String token() throws IOException, InterruptedException {
    String t = token;
    if (t != null && System.nanoTime() < tokenValidUntilNanos) {
      return t;
    }
    StringBuilder form = new StringBuilder();
    Credentials c = credentials;
    String secret = c.clientSecret();
    if (secret != null) {
      add(form, "grant_type", "client_credentials");
      add(form, "client_secret", secret);
    } else {
      add(form, "grant_type", "password");
      add(form, "username", String.valueOf(c.username()));
      add(form, "password", String.valueOf(c.password()));
    }
    add(form, "client_id", c.clientId());
    HttpRequest req =
        HttpRequest.newBuilder(c.tokenUrl())
            .timeout(timeout)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .POST(HttpRequest.BodyPublishers.ofString(form.toString()))
            .build();
    long requested = System.nanoTime();
    HttpResponse<String> resp = http.send(req, HttpResponse.BodyHandlers.ofString());
    if (resp.statusCode() != 200) {
      // Хариуны биеийг хэвлэхгүй — нууц мэдээлэл агуулж болзошгүй.
      throw new IOException("Token авч чадсангүй: HTTP " + resp.statusCode());
    }
    JsonNode body = JSON.readTree(resp.body());
    String access = body.path("access_token").asText("");
    if (access.isEmpty()) {
      throw new IOException("Token-ий хариунд access_token алга");
    }
    long ttlSec = Math.max(0, body.path("expires_in").asLong(60) - 30);
    token = access;
    tokenValidUntilNanos = requested + ttlSec * 1_000_000_000L;
    return access;
  }

  private static void add(StringBuilder form, String key, String value) {
    if (!form.isEmpty()) {
      form.append('&');
    }
    form.append(key).append('=').append(URLEncoder.encode(value, StandardCharsets.UTF_8));
  }
}
