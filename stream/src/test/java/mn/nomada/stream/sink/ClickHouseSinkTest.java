package mn.nomada.stream.sink;

import static mn.nomada.stream.TestRecords.at;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.Stats;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** ClickHouse-ийн HTTP хариуг дуурайсан сервертэй: хортой мөрийг тусгаарлах, дахин оролдох. */
class ClickHouseSinkTest {

  private HttpServer server;
  private final AtomicInteger requests = new AtomicInteger();
  private final List<Integer> insertedRows = new ArrayList<>();
  private volatile int status = 200;

  @BeforeEach
  void setUp() throws IOException {
    server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    server.createContext(
        "/",
        exchange -> {
          requests.incrementAndGet();
          String body =
              new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
          int code = status;
          if (code == 200 && body.contains("\"trace_id\":\"poison\"")) {
            code = 400; // ClickHouse: Code 27 CANNOT_PARSE_INPUT_ASSERTION_FAILED г.м.
          }
          if (code == 200) {
            synchronized (insertedRows) {
              insertedRows.add((int) body.lines().count());
            }
          }
          byte[] reply =
              (code == 200 ? "" : "Code: 27. DB::Exception: test").getBytes(StandardCharsets.UTF_8);
          exchange.sendResponseHeaders(code, reply.length == 0 ? -1 : reply.length);
          exchange.getResponseBody().write(reply);
          exchange.close();
        });
    server.start();
  }

  @AfterEach
  void tearDown() {
    server.stop(0);
  }

  private ClickHouseSink sink(Stats stats) {
    return new ClickHouseSink(
        "http://" + server.getAddress().getHostString() + ":" + server.getAddress().getPort(),
        "gps",
        "gps",
        "x",
        Duration.ofSeconds(5),
        stats);
  }

  private static List<ConsumerRecord<String, byte[]>> batch(List<TelemetryRecord> records) {
    List<ConsumerRecord<String, byte[]>> batch = new ArrayList<>();
    for (int i = 0; i < records.size(); i++) {
      TelemetryRecord r = records.get(i);
      batch.add(new ConsumerRecord<>("telemetry.clean", 0, i, r.getUnitId(), r.toByteArray()));
    }
    return batch;
  }

  @Test
  void poisonRowIsIsolatedAndSkipped() throws Exception {
    List<TelemetryRecord> records = new ArrayList<>();
    for (int i = 0; i < 100; i++) {
      records.add(at(i).setTraceId(i == 37 ? "poison" : "ok").build());
    }
    Stats stats = new Stats();
    sink(stats).handle(batch(records));
    assertEquals(99, stats.chRows.sum());
    assertEquals(1, stats.chSkipped.sum());
    synchronized (insertedRows) {
      assertEquals(99, insertedRows.stream().mapToInt(Integer::intValue).sum());
    }
    // 1 + 2·log2(100) орчим — бүх мөрийг нэг нэгээр нь илгээхгүй.
    assertEquals(true, requests.get() < 20, "хүсэлт: " + requests.get());
  }

  @Test
  void serverErrorsAreRetriedNotSkipped() {
    status = 500;
    Stats stats = new Stats();
    assertThrows(IOException.class, () -> sink(stats).handle(batch(List.of(at(0).build()))));
    status = 404; // хүснэгт алга (migration хийгээгүй) — өгөгдлийг алгасахгүй
    assertThrows(IOException.class, () -> sink(stats).handle(batch(List.of(at(0).build()))));
    assertEquals(0, stats.chSkipped.sum());
    assertEquals(0, stats.chRows.sum());
  }
}
