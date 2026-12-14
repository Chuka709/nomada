package mn.nomada.stream.sink;

import com.google.protobuf.InvalidProtocolBufferException;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.Stats;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * {@code telemetry.clean} → ClickHouse {@code positions} (HTTP, JSONEachRow, нэг багц = нэг insert;
 * docs/15: ≥ 10k мөр эсвэл 1 сек). Дахин оролдлого нь ижил мөрүүдийг дахин бичиж болно —
 * ReplacingMergeTree ORDER BY түлхүүрээр нэгтгэнэ.
 */
public final class ClickHouseSink implements BatchingConsumer.Handler {

  private static final Logger LOG = LoggerFactory.getLogger(ClickHouseSink.class);

  private final HttpClient http;
  private final URI uri;
  private final String user;
  private final String password;
  private final Duration timeout;
  private final Stats stats;

  public ClickHouseSink(
      String baseUrl,
      String database,
      String user,
      String password,
      Duration timeout,
      Stats stats) {
    this.http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    String query = "INSERT INTO " + ClickHouseRows.TABLE + " FORMAT JSONEachRow";
    this.uri =
        URI.create(
            baseUrl.replaceAll("/+$", "")
                + "/?database="
                + URLEncoder.encode(database, StandardCharsets.UTF_8)
                + "&query="
                + URLEncoder.encode(query, StandardCharsets.UTF_8)
                // Алдааг HTTP статусаар найдвартай буцаана (хариуг бүтэн бичигдсэний дараа).
                + "&wait_end_of_query=1");
    this.user = user;
    this.password = password;
    this.timeout = timeout;
    this.stats = stats;
  }

  /**
   * ClickHouse өгөгдлийг татгалзсан (HTTP 400: parse, төрөл, хүрээ) — дахин оролдоход
   * өөрчлөгдөхгүй.
   */
  static final class RejectedException extends IOException {
    RejectedException(String message) {
      super(message);
    }
  }

  @Override
  public void handle(List<ConsumerRecord<String, byte[]>> batch) throws Exception {
    List<TelemetryRecord> rows = new ArrayList<>(batch.size());
    int skipped = 0;
    for (ConsumerRecord<String, byte[]> record : batch) {
      TelemetryRecord telemetry = parse(record);
      if (telemetry == null || !ClickHouseRows.valid(telemetry)) {
        skipped++;
        continue;
      }
      rows.add(telemetry);
    }
    int rejected = rows.isEmpty() ? 0 : insertIsolating(rows);
    stats.chRows.add(rows.size() - rejected);
    stats.chBatches.increment();
    skipped += rejected;
    if (skipped > 0) {
      stats.chSkipped.add(skipped);
      LOG.warn(
          "clickhouse: {} мөр алгаслаа (protobuf, UUID буруу эсвэл ClickHouse татгалзсан)",
          skipped);
    }
  }

  /**
   * Багцыг бичнэ. ClickHouse өгөгдлийг татгалзвал (400) хоёр хувааж, татгалзсан мөрийг тусгаарлан
   * алгасна — нэг хортой мөр partition-ийг түгжихгүй (docs/12). Түүхий пакет {@code raw.packets}-д
   * үлдэнэ. Сүлжээ, 5xx, timeout, эрх (403/404) — шидэж, бүх багцыг дахин оролдоно.
   *
   * @return алгассан мөрийн тоо
   */
  private int insertIsolating(List<TelemetryRecord> rows) throws IOException, InterruptedException {
    try {
      insert(body(rows));
      return 0;
    } catch (RejectedException e) {
      if (rows.size() == 1) {
        TelemetryRecord r = rows.get(0);
        LOG.warn(
            "clickhouse: мөр татгалзагдлаа (unit={} packet={} index={}): {}",
            r.getUnitId(),
            r.getPacketId(),
            r.getRecordIndex(),
            e.getMessage());
        return 1;
      }
      int half = rows.size() / 2;
      return insertIsolating(rows.subList(0, half))
          + insertIsolating(rows.subList(half, rows.size()));
    }
  }

  private static byte[] body(List<TelemetryRecord> rows) throws IOException {
    ByteArrayOutputStream body = new ByteArrayOutputStream(rows.size() * 400);
    for (TelemetryRecord r : rows) {
      ClickHouseRows.write(r, body);
    }
    return body.toByteArray();
  }

  private void insert(byte[] body) throws IOException, InterruptedException {
    long start = System.nanoTime();
    HttpRequest request =
        HttpRequest.newBuilder(uri)
            .timeout(timeout)
            .header("X-ClickHouse-User", user)
            .header("X-ClickHouse-Key", password)
            .header("Content-Type", "application/x-ndjson")
            .POST(HttpRequest.BodyPublishers.ofByteArray(body))
            .build();
    HttpResponse<String> response = http.send(request, HttpResponse.BodyHandlers.ofString());
    if (response.statusCode() != 200) {
      String text = response.body();
      String message =
          "ClickHouse HTTP "
              + response.statusCode()
              + ": "
              + text.substring(0, Math.min(text.length(), 500)).strip();
      throw response.statusCode() == 400
          ? new RejectedException(message)
          : new IOException(message);
    }
    stats.recordInsertLatency((System.nanoTime() - start) / 1_000_000);
  }

  private static @Nullable TelemetryRecord parse(ConsumerRecord<String, byte[]> record) {
    byte[] value = record.value();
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
