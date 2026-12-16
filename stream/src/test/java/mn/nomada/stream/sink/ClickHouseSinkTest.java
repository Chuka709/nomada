package mn.nomada.stream.sink;

import static mn.nomada.stream.TestRecords.at;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;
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
import mn.nomada.stream.Topics;
import mn.nomada.stream.dlq.Dlq;
import mn.nomada.stream.dlq.RecordingDlqWriter;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** ClickHouse-ийн HTTP хариуг дуурайсан сервертэй: хортой мөрийг тусгаарлах, дахин оролдох. */
class ClickHouseSinkTest {

  private HttpServer server;
  private final AtomicInteger requests = new AtomicInteger();
  private final List<Integer> insertedRows = new ArrayList<>();
  private volatile int status = 200;
  private final RecordingDlqWriter dlq = new RecordingDlqWriter();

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

  private ClickHouseSink<TelemetryRecord> sink(Stats stats) {
    return ClickHouseSink.positions(
        "http://" + server.getAddress().getHostString() + ":" + server.getAddress().getPort(),
        "gps",
        "gps",
        "x",
        Duration.ofSeconds(5),
        stats,
        dlq);
  }

  private static List<ConsumerRecord<String, byte[]>> batch(List<TelemetryRecord> records) {
    List<ConsumerRecord<String, byte[]>> batch = new ArrayList<>();
    for (int i = 0; i < records.size(); i++) {
      TelemetryRecord r = records.get(i);
      batch.add(new ConsumerRecord<>("telemetry.clean", 0, i, r.getUnitId(), r.toByteArray()));
    }
    return batch;
  }

  /** Том мөрүүд (түүхий пакет) нэг insert-д багтахгүй бол хэд хэдэн хэсэгт хуваагдана. */
  @Test
  void largeRowsAreSplitIntoSeveralInserts() throws Exception {
    Stats stats = new Stats();
    ClickHouseSink<mn.nomada.schemas.telemetry.v1.RawPacket> sink =
        new ClickHouseSink<>(
            RawPacketRows.RAW,
            stats.rawPackets,
            "http://" + server.getAddress().getHostString() + ":" + server.getAddress().getPort(),
            "gps",
            "gps",
            "x",
            Duration.ofSeconds(5),
            stats,
            dlq);
    // 64 KB payload → ≈ 128 KB hex мөр; 100 мөр ≈ 12.8 MB > 8 MB.
    byte[] value =
        RawPacketRowsTest.raw()
            .setPayload(
                com.google.protobuf.ByteString.copyFrom(new byte[RawPacketRows.MAX_PAYLOAD_BYTES]))
            .build()
            .toByteArray();
    List<ConsumerRecord<String, byte[]>> batch = new ArrayList<>();
    for (int i = 0; i < 100; i++) {
      batch.add(new ConsumerRecord<>("raw.packets", 0, i, "k", value));
    }
    sink.handle(batch);
    assertEquals(100, stats.rawPackets.rows().sum());
    assertEquals(2, requests.get(), "8 MB-аар хуваасан insert");
    synchronized (insertedRows) {
      assertEquals(100, insertedRows.stream().mapToInt(Integer::intValue).sum());
    }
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
    // Татгалзсан мөр алдагдахгүй: эх байт, эх байршил, шалтгаантай DLQ-д.
    assertEquals(1, dlq.written.size());
    ProducerRecord<String, byte[]> dead = dlq.written.get(0);
    assertEquals(Topics.STREAM_DLQ, dead.topic());
    assertEquals(records.get(37).getUnitId(), dead.key());
    assertArrayEquals(records.get(37).toByteArray(), dead.value());
    assertEquals("clickhouse", RecordingDlqWriter.header(dead.headers(), Dlq.STAGE));
    assertEquals("rejected", RecordingDlqWriter.header(dead.headers(), Dlq.REASON));
    assertEquals("telemetry.clean", RecordingDlqWriter.header(dead.headers(), Dlq.SOURCE_TOPIC));
    assertEquals("37", RecordingDlqWriter.header(dead.headers(), Dlq.SOURCE_OFFSET));
    assertEquals(1, stats.dlq.sum());
  }

  @Test
  void unparsableAndInvalidIdRowsGoToDlqWithoutInsert() throws Exception {
    List<ConsumerRecord<String, byte[]>> batch = new ArrayList<>(batch(List.of(at(0).build())));
    batch.add(
        new ConsumerRecord<>(
            "telemetry.clean", 1, 5, "k1", new byte[] {(byte) 0xff, (byte) 0xff, 0x01}));
    TelemetryRecord badId = at(1).setUnitId("not-a-uuid").build();
    batch.add(new ConsumerRecord<>("telemetry.clean", 2, 9, "k2", badId.toByteArray()));
    Stats stats = new Stats();
    sink(stats).handle(batch);
    assertEquals(1, stats.chRows.sum());
    assertEquals(2, dlq.written.size());
    assertEquals("protobuf", RecordingDlqWriter.header(dlq.written.get(0).headers(), Dlq.REASON));
    assertEquals("5", RecordingDlqWriter.header(dlq.written.get(0).headers(), Dlq.SOURCE_OFFSET));
    assertEquals("invalid_id", RecordingDlqWriter.header(dlq.written.get(1).headers(), Dlq.REASON));
  }

  @Test
  void dlqFailureFailsTheBatchSoOffsetsAreNotCommitted() {
    List<TelemetryRecord> records = new ArrayList<>();
    for (int i = 0; i < 4; i++) {
      records.add(at(i).setTraceId(i == 2 ? "poison" : "ok").build());
    }
    dlq.fail = true;
    Stats stats = new Stats();
    assertThrows(Exception.class, () -> sink(stats).handle(batch(records)));
    assertEquals(0, stats.dlq.sum());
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
