package mn.nomada.stream.alerts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import mn.nomada.schemas.telemetry.v1.ParamValue;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;

/** API-ийн {@code calibrate}, {@code readSensor}-той ижил тооцоо. */
class SensorTest {

  private static final ObjectMapper JSON = new ObjectMapper();

  private static ParamValue param(JsonNode v) {
    ParamValue.Builder b = ParamValue.newBuilder();
    return (v.isIntegralNumber()
            ? b.setInt64Value(v.asLong())
            : v.isNumber() ? b.setDoubleValue(v.asDouble()) : b.setStringValue(v.asText()))
        .build();
  }

  @TestFactory
  Stream<DynamicTest> sharedCases() throws IOException {
    JsonNode file = JSON.readTree(Path.of("../schemas/sensors/cases.json").toFile());
    List<DynamicTest> tests = new ArrayList<>();
    for (JsonNode c : file.path("cases")) {
      tests.add(
          DynamicTest.dynamicTest(
              c.path("name").asText(),
              () -> {
                StringBuilder table = new StringBuilder();
                for (JsonNode p : c.path("table")) {
                  table
                      .append(table.isEmpty() ? "" : ",")
                      .append("{\"x\":%s,\"y\":%s}".formatted(p.get(0), p.get(1)));
                }
                Sensor s =
                    Sensor.parse(
                        JSON.readTree(
                            "{\"sources\":[{\"param\":\"x\",\"factor\":1}],\"calibrations\":[{\"table\":["
                                + table
                                + "]}]}"));
                for (JsonNode v : c.path("values")) {
                  Sensor.Reading r = s.read(Map.of("x", param(v.get(0))), 0, null);
                  assertNotNull(r);
                  assertEquals(v.get(1).asDouble(), r.value());
                }
              }));
    }
    for (JsonNode c : file.path("readings")) {
      tests.add(
          DynamicTest.dynamicTest(
              c.path("name").asText(),
              () -> {
                Sensor s = Sensor.parse(c.path("sensor"));
                for (JsonNode v : c.path("values")) {
                  Map<String, ParamValue> params = new HashMap<>();
                  v.get(0).properties().forEach(e -> params.put(e.getKey(), param(e.getValue())));
                  Boolean ignition = v.get(2).isNull() ? null : v.get(2).asBoolean();
                  Sensor.Reading r = s.read(params, v.get(1).asLong(), ignition);
                  if (v.get(3).isTextual()) {
                    assertNull(r);
                    continue;
                  }
                  assertNotNull(r);
                  assertEquals(v.get(3).isNull() ? null : v.get(3).asDouble(), r.value());
                }
              }));
    }
    return tests.stream();
  }

  @Test
  void rejectsBrokenSpec() throws IOException {
    JsonNode empty = JSON.readTree("{}");
    assertThrows(IllegalArgumentException.class, () -> Sensor.parse(empty));
    JsonNode date =
        JSON.readTree(
            "{\"sources\":[{\"param\":\"x\",\"factor\":1}],\"calibrations\":[{\"valid_from\":\"өчигдөр\"}]}");
    assertThrows(IllegalArgumentException.class, () -> Sensor.parse(date));
  }
}
