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
import mn.nomada.stream.Stats;
import mn.nomada.stream.Topics;
import mn.nomada.stream.dlq.Dlq;
import mn.nomada.stream.dlq.DlqWriter;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Kafka topic → ClickHouse-ийн нэг хүснэгт (HTTP, JSONEachRow, нэг багц = нэг insert; docs/15: ≥
 * 10k мөр эсвэл 1 сек). Мөрийн хэлбэрийг {@link RowFormat} тодорхойлно: {@code telemetry.clean} →
 * {@code positions} ({@link ClickHouseRows#FORMAT}), {@code raw.packets}/{@code raw.undecoded} →
 * {@code raw_packets}/{@code undecoded_packets} ({@link RawPacketRows}). Дахин оролдлого нь ижил
 * мөрүүдийг дахин бичиж болно — ReplacingMergeTree ORDER BY түлхүүрээр нэгтгэнэ.
 */
public final class ClickHouseSink<T> implements BatchingConsumer.Handler {

  private static final Logger LOG = LoggerFactory.getLogger(ClickHouseSink.class);

  private final HttpClient http;
  private final URI uri;
  private final String user;
  private final String password;
  private final Duration timeout;
  private final Stats stats;
  private final Stats.Sink counters;
  private final DlqWriter dlq;
  private final RowFormat<T> format;

  /** {@code telemetry.clean} → {@code positions}. */
  public static ClickHouseSink<mn.nomada.schemas.telemetry.v1.TelemetryRecord> positions(
      String baseUrl,
      String database,
      String user,
      String password,
      Duration timeout,
      Stats stats,
      DlqWriter dlq) {
    return new ClickHouseSink<>(
        ClickHouseRows.FORMAT,
        stats.positions,
        baseUrl,
        database,
        user,
        password,
        timeout,
        stats,
        dlq);
  }

  public ClickHouseSink(
      RowFormat<T> format,
      Stats.Sink counters,
      String baseUrl,
      String database,
      String user,
      String password,
      Duration timeout,
      Stats stats,
      DlqWriter dlq) {
    this.format = format;
    this.counters = counters;
    this.http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    String query = "INSERT INTO " + format.table() + " FORMAT JSONEachRow";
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
    this.dlq = dlq;
  }

  /**
   * Нэг insert-ийн дээд хэмжээ (JSON байт). Түүхий пакетын мөр телеметрийнхээс том (payload_hex) —
   * 10k мөрийн багц ClickHouse-ийн санах ойн хязгаарыг давж болно (local: Code 241). Багцыг үүгээр
   * хувааж бичнэ; offset-ийг бүх хэсэг амжилттай болсны дараа commit (BatchingConsumer).
   */
  static final int MAX_INSERT_BYTES = 8 * 1024 * 1024;

  /** Багцын мөр: эх Kafka бичлэг (DLQ-д эх байтыг хадгалах) + задарсан мессеж + JSON мөр. */
  @SuppressWarnings("ArrayRecordComponent")
  private record Row<T>(ConsumerRecord<String, byte[]> source, T value, byte[] line) {}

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
    List<Row<T>> rows = new ArrayList<>(batch.size());
    List<ProducerRecord<String, byte[]>> dead = new ArrayList<>();
    for (ConsumerRecord<String, byte[]> record : batch) {
      T value = parse(record);
      if (value == null) {
        if (record.value() != null) {
          dead.add(toDlq(record, Dlq.Reason.PROTOBUF, "protobuf задрахгүй"));
        }
        continue;
      }
      RowFormat.Rejection rejection = format.invalid(value);
      if (rejection != null) {
        dead.add(toDlq(record, rejection.reason(), rejection.detail()));
        continue;
      }
      ByteArrayOutputStream line = new ByteArrayOutputStream(512);
      format.write(value, line);
      rows.add(new Row<>(record, value, line.toByteArray()));
    }
    int skipped = dead.size();
    int rejected = 0;
    int from = 0;
    long size = 0;
    for (int i = 0; i < rows.size(); i++) {
      int len = rows.get(i).line().length;
      if (i > from && size + len > MAX_INSERT_BYTES) {
        rejected += insertIsolating(rows.subList(from, i), dead);
        from = i;
        size = 0;
      }
      size += len;
    }
    if (from < rows.size()) {
      rejected += insertIsolating(rows.subList(from, rows.size()), dead);
    }
    // Offset-ийг commit хийхээс өмнө (BatchingConsumer) DLQ-д баталгаатай бичнэ — алдаа гарвал бүх
    // багцыг дахин (ReplacingMergeTree давхардлыг нэгтгэнэ).
    if (!dead.isEmpty()) {
      dlq.write(dead);
      stats.dlq.add(dead.size());
    }
    counters.rows().add(rows.size() - rejected);
    counters.batches().increment();
    skipped += rejected;
    if (skipped > 0) {
      counters.skipped().add(skipped);
      LOG.warn(
          "clickhouse {}: {} мөр алгасаж stream.dlq-д бичлээ (protobuf, буруу утга эсвэл"
              + " ClickHouse татгалзсан)",
          format.table(),
          skipped);
    }
  }

  private static ProducerRecord<String, byte[]> toDlq(
      ConsumerRecord<String, byte[]> source, Dlq.Reason reason, String detail) {
    return new ProducerRecord<>(
        Topics.STREAM_DLQ,
        null,
        source.key(),
        source.value(),
        Dlq.headers(
            Dlq.Stage.CLICKHOUSE,
            reason,
            detail,
            source.topic(),
            source.partition(),
            source.offset(),
            System.currentTimeMillis()));
  }

  /**
   * Багцыг бичнэ. ClickHouse өгөгдлийг татгалзвал (400) хоёр хувааж, татгалзсан мөрийг тусгаарлан
   * {@code dead}-д нэмнэ — нэг хортой мөр partition-ийг түгжихгүй (docs/12). Сүлжээ, 5xx, timeout,
   * эрх (403/404) — шидэж, бүх багцыг дахин оролдоно.
   *
   * @return татгалзсан мөрийн тоо
   */
  private int insertIsolating(List<Row<T>> rows, List<ProducerRecord<String, byte[]>> dead)
      throws IOException, InterruptedException {
    try {
      insert(body(rows));
      return 0;
    } catch (RejectedException e) {
      if (rows.size() == 1) {
        Row<T> row = rows.get(0);
        LOG.warn(
            "clickhouse {}: мөр татгалзагдлаа ({}): {}",
            format.table(),
            format.describe(row.value()),
            e.getMessage());
        dead.add(toDlq(row.source(), Dlq.Reason.REJECTED, String.valueOf(e.getMessage())));
        return 1;
      }
      int half = rows.size() / 2;
      return insertIsolating(rows.subList(0, half), dead)
          + insertIsolating(rows.subList(half, rows.size()), dead);
    }
  }

  private static <T> byte[] body(List<Row<T>> rows) {
    int total = 0;
    for (Row<T> r : rows) {
      total += r.line().length;
    }
    ByteArrayOutputStream body = new ByteArrayOutputStream(total);
    for (Row<T> r : rows) {
      body.writeBytes(r.line());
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

  private @Nullable T parse(ConsumerRecord<String, byte[]> record) {
    byte[] value = record.value();
    if (value == null) {
      return null;
    }
    try {
      return format.parse(value);
    } catch (InvalidProtocolBufferException e) {
      return null;
    }
  }
}
