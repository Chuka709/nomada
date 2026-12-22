package mn.nomada.stream.sink;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;

/** Centrifugo HTTP {@code /api/batch}. Сүлжээ, timeout, HTTP ≠ 200, хариу бүтэн биш бол шидэнэ. */
public final class CentrifugoClient {

  private static final ObjectMapper JSON = new ObjectMapper();

  private final HttpClient http;
  private final URI uri;
  private final String apiKey;
  private final Duration timeout;

  public CentrifugoClient(String baseUrl, String apiKey, Duration timeout) {
    this.http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();
    this.uri = URI.create(baseUrl.replaceAll("/+$", "") + "/api/batch");
    this.apiKey = apiKey;
    this.timeout = timeout;
  }

  /** Буцаах утга: команд бүрийн reply, ижил дарааллаар ({@code error} талбартай байж болно). */
  public JsonNode batch(ArrayNode commands) throws IOException, InterruptedException {
    ObjectNode body = JSON.createObjectNode();
    body.set("commands", commands);
    body.put("parallel", true);
    HttpRequest request =
        HttpRequest.newBuilder(uri)
            .timeout(timeout)
            .header("X-API-Key", apiKey)
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofByteArray(JSON.writeValueAsBytes(body)))
            .build();
    HttpResponse<String> response =
        http.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
    if (response.statusCode() != 200) {
      throw new IOException(
          "Centrifugo HTTP " + response.statusCode() + ": " + head(response.body()).strip());
    }
    JsonNode answer = JSON.readTree(response.body());
    JsonNode replies = answer.path("replies");
    if (answer.has("error") || !replies.isArray() || replies.size() != commands.size()) {
      throw new IOException(
          "Centrifugo: хүлээгээгүй хариу ("
              + commands.size()
              + " команд): "
              + head(answer.toString()));
    }
    return replies;
  }

  private static String head(String s) {
    return s.substring(0, Math.min(s.length(), 300));
  }
}
