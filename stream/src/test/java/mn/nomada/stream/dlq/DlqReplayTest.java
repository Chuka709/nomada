package mn.nomada.stream.dlq;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.Optional;
import mn.nomada.stream.Topics;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.header.Headers;
import org.apache.kafka.common.header.internals.RecordHeaders;
import org.apache.kafka.common.record.TimestampType;
import org.junit.jupiter.api.Test;

class DlqReplayTest {

  private static final byte[] VALUE = {1, 2, 3};

  private static ConsumerRecord<String, byte[]> dead(Headers h) {
    return new ConsumerRecord<>(
        Topics.STREAM_DLQ,
        4,
        77,
        0L,
        TimestampType.CREATE_TIME,
        0,
        VALUE.length,
        "unit-1",
        VALUE,
        h,
        Optional.empty());
  }

  private static Headers headers(String stage, String reason, String source, long atMs) {
    Headers h =
        Dlq.headers(Dlq.Stage.valueOf(stage), Dlq.Reason.valueOf(reason), "x", source, 3, 9, atMs);
    h.add("trace", "abc".getBytes(StandardCharsets.UTF_8));
    return h;
  }

  @Test
  void replaysToSourceTopicWithOriginalBytesAndProvenance() {
    ProducerRecord<String, byte[]> r =
        DlqReplay.replay(
                dead(headers("CLICKHOUSE", "REJECTED", Topics.TELEMETRY_CLEAN, 1000)),
                DlqReplay.Filter.all())
            .orElseThrow();
    assertEquals(Topics.TELEMETRY_CLEAN, r.topic());
    assertEquals("unit-1", r.key());
    assertArrayEquals(VALUE, r.value());
    assertEquals("stream.dlq/4/77", DlqReplay.header(r.headers(), DlqReplay.REPLAYED_FROM));
    assertEquals("abc", DlqReplay.header(r.headers(), "trace"));
    assertNull(DlqReplay.header(r.headers(), Dlq.REASON), "dlq.* header-ийг хасна");
  }

  @Test
  void filtersByStageReasonAndTime() {
    ConsumerRecord<String, byte[]> d =
        dead(headers("DEDUPE", "PROTOBUF", Topics.TELEMETRY_DECODED, 5000));
    assertTrue(
        DlqReplay.replay(d, new DlqReplay.Filter("dedupe", "protobuf", 0, 6000)).isPresent());
    assertTrue(DlqReplay.replay(d, new DlqReplay.Filter("clickhouse", null, 0, 6000)).isEmpty());
    assertTrue(DlqReplay.replay(d, new DlqReplay.Filter(null, "rejected", 0, 6000)).isEmpty());
    assertTrue(DlqReplay.replay(d, new DlqReplay.Filter(null, null, 5001, 6000)).isEmpty());
    assertTrue(DlqReplay.replay(d, new DlqReplay.Filter(null, null, 0, 5000)).isEmpty());
  }

  @Test
  void neverWritesToTopicsOutsideTheAllowlist() {
    for (String target : new String[] {"device.registry", "unit.groups", Topics.STREAM_DLQ, ""}) {
      assertTrue(
          DlqReplay.replay(dead(headers("DEDUPE", "PROTOBUF", target, 1)), DlqReplay.Filter.all())
              .isEmpty(),
          target);
    }
    assertTrue(DlqReplay.replay(dead(new RecordHeaders()), DlqReplay.Filter.all()).isEmpty());
  }
}
