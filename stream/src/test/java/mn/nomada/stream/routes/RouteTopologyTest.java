package mn.nomada.stream.routes;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.nio.file.Path;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Properties;
import mn.nomada.schemas.route.v1.RouteEvent;
import mn.nomada.schemas.route.v1.RouteStops;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.stream.Records;
import mn.nomada.stream.TestRecords;
import mn.nomada.stream.Topics;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;
import org.apache.kafka.common.serialization.ByteArraySerializer;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.apache.kafka.common.serialization.StringSerializer;
import org.apache.kafka.streams.KeyValue;
import org.apache.kafka.streams.StreamsConfig;
import org.apache.kafka.streams.TestInputTopic;
import org.apache.kafka.streams.TestOutputTopic;
import org.apache.kafka.streams.TopologyTestDriver;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** telemetry.clean → route.events: чанар, өөр байгууллага, төлөв цэвэрлэх, эвдэрсэн маршрут. */
class RouteTopologyTest {

  private static final String ROUTE = "66666666-6666-4666-8666-666666666666";
  private static final String STOP = "77777777-7777-4777-8777-777777777777";

  private final RouteBook book = new RouteBook();
  private final RouteBook.Copy copy = book.new Copy();
  private final RouteStats stats = new RouteStats(new SimpleMeterRegistry());
  private TopologyTestDriver driver;
  private TestInputTopic<String, byte[]> in;
  private TestOutputTopic<String, byte[]> out;

  @BeforeEach
  void start(@TempDir Path state) {
    Properties p = new Properties();
    // Ердийн хавтсанд тасарсан өмнөх ажиллуулалтын төлөв үлдэж болно.
    p.put(StreamsConfig.STATE_DIR_CONFIG, state.toString());
    p.put(StreamsConfig.APPLICATION_ID_CONFIG, "routes-test");
    p.put(StreamsConfig.BOOTSTRAP_SERVERS_CONFIG, "unused:9092");
    driver = new TopologyTestDriver(RouteTopology.build(book, stats), p, TestRecords.T0);
    in =
        driver.createInputTopic(
            Topics.TELEMETRY_CLEAN, new StringSerializer(), new ByteArraySerializer());
    out =
        driver.createOutputTopic(
            Topics.ROUTE_EVENTS, new StringDeserializer(), new ByteArrayDeserializer());
    copy.install();
  }

  @AfterEach
  void stop() {
    driver.close();
  }

  static byte[] route(String tenant, long fromMs) {
    return RouteStops.newBuilder()
        .setTenantId(tenant)
        .setRouteId(ROUTE)
        .setUnitId(TestRecords.UNIT)
        .setSpecJson(
            "{\"from_ms\" : "
                + fromMs
                + ", \"stops\" : [{\"id\" : \""
                + STOP
                + "\", \"lat\" : 47.9184, \"lon\" : 106.9177, \"radius_m\" : 200}]}")
        .build()
        .toByteArray();
  }

  private void send(long seconds, double lat, PositionQuality quality) {
    in.pipeInput(
        TestRecords.UNIT,
        TestRecords.at(seconds, lat, 106.9177).setQuality(quality).build().toByteArray());
  }

  private void visit() {
    send(0, 47.9184, PositionQuality.POSITION_QUALITY_OK);
    send(130, 47.9184, PositionQuality.POSITION_QUALITY_OK);
    send(200, 47.93, PositionQuality.POSITION_QUALITY_OK);
  }

  @Test
  void arrivesAndDeparts() throws Exception {
    copy.apply(Topics.ROUTE_STOPS, ROUTE, route(TestRecords.TENANT, 0));
    visit();
    List<KeyValue<String, byte[]>> list = out.readKeyValuesToList();
    assertEquals(2, list.size());
    assertEquals(TestRecords.UNIT, list.get(0).key);
    RouteEvent a = RouteEvent.parseFrom(list.get(0).value);
    RouteEvent d = RouteEvent.parseFrom(list.get(1).value);
    assertEquals(RouteEvent.Type.TYPE_ARRIVED, a.getType());
    assertEquals(ROUTE, a.getRouteId());
    assertEquals(STOP, a.getStopId());
    assertEquals(TestRecords.T0, Records.instant(a.getOccurredAt()));
    assertEquals(RouteEvent.Type.TYPE_DEPARTED, d.getType());
    assertEquals(TestRecords.T0.plusSeconds(200), Records.instant(d.getOccurredAt()));
  }

  @Test
  void ignoresBadQualityOtherTenantAndBeforeStart() {
    copy.apply(Topics.ROUTE_STOPS, ROUTE, route(TestRecords.TENANT, 0));
    send(0, 47.9184, PositionQuality.POSITION_QUALITY_OK);
    send(130, 47.9184, PositionQuality.POSITION_QUALITY_JUMP);
    assertTrue(out.isEmpty());
    copy.apply(Topics.ROUTE_STOPS, ROUTE, route("99999999-9999-4999-8999-999999999999", 0));
    visit();
    assertTrue(out.isEmpty());
    copy.apply(
        Topics.ROUTE_STOPS,
        ROUTE,
        route(TestRecords.TENANT, TestRecords.T0.plusSeconds(1000).toEpochMilli()));
    visit();
    assertTrue(out.isEmpty());
  }

  @Test
  void forgetsStateWhenRouteEnds() {
    copy.apply(Topics.ROUTE_STOPS, ROUTE, route(TestRecords.TENANT, 0));
    send(0, 47.9184, PositionQuality.POSITION_QUALITY_OK);
    var store = driver.<String, byte[]>getKeyValueStore(RouteTopology.STATE_STORE);
    assertNotNull(store.get(TestRecords.UNIT));
    copy.apply(Topics.ROUTE_STOPS, ROUTE, null);
    send(10, 47.9184, PositionQuality.POSITION_QUALITY_OK);
    assertNull(store.get(TestRecords.UNIT));
  }

  @Test
  void brokenRouteIsSkipped() {
    copy.apply(Topics.ROUTE_STOPS, ROUTE, route(TestRecords.TENANT, 0));
    copy.apply(
        Topics.ROUTE_STOPS,
        ROUTE,
        RouteStops.newBuilder()
            .setTenantId(TestRecords.TENANT)
            .setRouteId(ROUTE)
            .setUnitId(TestRecords.UNIT)
            .setSpecJson("{\"stops\":[{}]}")
            .build()
            .toByteArray());
    copy.apply(Topics.ROUTE_STOPS, "x", "y".getBytes(StandardCharsets.UTF_8));
    visit();
    assertTrue(out.isEmpty());
  }
}
