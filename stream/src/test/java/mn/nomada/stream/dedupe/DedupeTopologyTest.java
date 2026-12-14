package mn.nomada.stream.dedupe;

import static mn.nomada.stream.TestRecords.at;
import static org.junit.jupiter.api.Assertions.assertEquals;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Properties;
import java.util.UUID;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.Stats;
import mn.nomada.stream.TestRecords;
import mn.nomada.stream.Topics;
import mn.nomada.stream.quality.QualityFilter;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;
import org.apache.kafka.common.serialization.ByteArraySerializer;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.apache.kafka.common.serialization.StringSerializer;
import org.apache.kafka.streams.StreamsConfig;
import org.apache.kafka.streams.TestInputTopic;
import org.apache.kafka.streams.TestOutputTopic;
import org.apache.kafka.streams.TopologyTestDriver;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class DedupeTopologyTest {

  private final Stats stats = new Stats();
  private TopologyTestDriver driver;
  private TestInputTopic<String, byte[]> in;
  private TestOutputTopic<String, byte[]> out;

  @BeforeEach
  void setUp() {
    Properties props = new Properties();
    props.put(StreamsConfig.APPLICATION_ID_CONFIG, "test-" + UUID.randomUUID());
    props.put(StreamsConfig.BOOTSTRAP_SERVERS_CONFIG, "dummy:9092");
    driver =
        new TopologyTestDriver(
            DedupeTopology.build(Duration.ofHours(1), QualityFilter.Config.defaults(), stats),
            props);
    in =
        driver.createInputTopic(
            Topics.TELEMETRY_DECODED, new StringSerializer(), new ByteArraySerializer());
    out =
        driver.createOutputTopic(
            Topics.TELEMETRY_CLEAN, new StringDeserializer(), new ByteArrayDeserializer());
  }

  @AfterEach
  void tearDown() {
    driver.close();
  }

  private void send(TelemetryRecord r, Instant at) {
    in.pipeInput(r.getUnitId(), r.toByteArray(), at);
  }

  private List<TelemetryRecord> output() {
    return out.readValuesToList().stream()
        .map(v -> {
          try {
            return TelemetryRecord.parseFrom(v);
          } catch (Exception e) {
            throw new AssertionError(e);
          }
        })
        .toList();
  }

  @Test
  void dropsRetransmitWithinWindow() {
    Instant now = TestRecords.T0;
    TelemetryRecord first = at(0).build();
    send(first, now);
    send(first.toBuilder().setPacketId(UUID.randomUUID().toString()).build(), now.plusSeconds(30));
    // Өөр DC-ийн хуулбар — producer-ийн цаг бага зэрэг өмнө.
    send(first.toBuilder().setTraceId("dc2").build(), now.minusSeconds(2));
    send(at(10).build(), now.plusSeconds(40));
    List<TelemetryRecord> result = output();
    assertEquals(2, result.size());
    assertEquals(2, stats.duplicates.sum());
    assertEquals(first.getPacketId(), result.get(0).getPacketId());
  }

  @Test
  void copyAfterWindowPasses() {
    TelemetryRecord first = at(0).build();
    send(first, TestRecords.T0);
    send(first, TestRecords.T0.plus(Duration.ofHours(2)));
    assertEquals(2, output().size());
  }

  @Test
  void setsQualityAndSkipsGarbage() {
    send(at(0).build(), TestRecords.T0);
    in.pipeInput(TestRecords.UNIT, new byte[] {(byte) 0xff, 0x01, 0x02}, TestRecords.T0);
    send(at(10, 43.0, 106.9).build(), TestRecords.T0.plusSeconds(10));
    send(at(20, 47.9186, 106.9177).build(), TestRecords.T0.plusSeconds(20));
    List<TelemetryRecord> result = output();
    assertEquals(
        List.of(
            PositionQuality.POSITION_QUALITY_OK,
            PositionQuality.POSITION_QUALITY_JUMP,
            PositionQuality.POSITION_QUALITY_OK),
        result.stream().map(TelemetryRecord::getQuality).toList());
    assertEquals(1, stats.invalid.sum());
    assertEquals(1, stats.qualityCount("JUMP"));
  }
}
