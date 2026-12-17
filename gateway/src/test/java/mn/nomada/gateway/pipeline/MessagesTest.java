package mn.nomada.gateway.pipeline;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.Date;
import java.util.UUID;
import mn.nomada.gateway.Ids;
import mn.nomada.gateway.Main;
import mn.nomada.schemas.telemetry.v1.DeviceTimeStatus;
import mn.nomada.schemas.telemetry.v1.ParamValue;
import org.junit.jupiter.api.Test;
import org.traccar.model.CellTower;
import org.traccar.model.Network;
import org.traccar.model.Position;

class MessagesTest {

  @Test
  void deviceTimeStatus() {
    Instant now = Instant.parse("2026-12-14T00:00:00Z");
    assertEquals(DeviceTimeStatus.DEVICE_TIME_STATUS_OK, Messages.timeStatus(now, now));
    assertEquals(
        DeviceTimeStatus.DEVICE_TIME_STATUS_OK,
        Messages.timeStatus(now.minus(Duration.ofDays(30)), now),
        "хар хайрцгийн хоцорсон бичлэг хэвийн");
    assertEquals(
        DeviceTimeStatus.DEVICE_TIME_STATUS_FUTURE,
        Messages.timeStatus(now.plus(Duration.ofHours(1)), now));
    assertEquals(
        DeviceTimeStatus.DEVICE_TIME_STATUS_TOO_OLD,
        Messages.timeStatus(now.minus(Duration.ofDays(400)), now));
  }

  @Test
  void paramTypesArePreserved() {
    assertEquals(ParamValue.KindCase.BOOL_VALUE, kind(true));
    assertEquals(ParamValue.KindCase.INT64_VALUE, kind(12));
    assertEquals(ParamValue.KindCase.INT64_VALUE, kind(12L));
    assertEquals(ParamValue.KindCase.DOUBLE_VALUE, kind(12.5));
    assertEquals(ParamValue.KindCase.STRING_VALUE, kind("x"));
    assertEquals(ParamValue.KindCase.BYTES_VALUE, kind(new byte[] {1}));
    assertNull(Messages.param(null));
  }

  private static ParamValue.KindCase kind(Object value) {
    ParamValue param = Messages.param(value);
    assertTrue(param != null);
    return param.getKindCase();
  }

  @Test
  void recordMapsTraccarUnits() {
    Position position = new Position("teltonika");
    position.setTime(Date.from(Instant.parse("2026-12-13T10:00:00Z")));
    position.setValid(true);
    position.setLatitude(47.9);
    position.setLongitude(106.9);
    position.setAltitude(1350);
    position.setSpeed(10); // knot
    position.setCourse(359.6);
    position.set(Position.KEY_SATELLITES, 9);
    position.set(Position.KEY_IGNITION, true);
    position.set("io239", 1);

    Messages messages = Teltonika.messages();
    Frame frame =
        new Frame(
            new byte[] {1},
            Instant.parse("2026-12-13T10:00:05Z"),
            0,
            "p",
            "t".repeat(32),
            "1.2.3.4:5");
    var raw = messages.raw(frame, "teltonika", Teltonika.IMEI, null);
    var record = messages.record(raw, 3, position);
    assertEquals(3, record.getRecordIndex());
    assertEquals(18.52, record.getPosition().getSpeedKmh(), 1e-9);
    assertEquals(0, record.getPosition().getCourseDeg());
    assertEquals(9, record.getPosition().getSatellites());
    assertTrue(record.getIgnition());
    assertEquals(1, record.getParamsOrThrow("io239").getInt64Value());
    assertEquals(
        Instant.parse("2026-12-13T10:00:00Z").getEpochSecond(),
        record.getDeviceTime().getSeconds());
    assertEquals(DeviceTimeStatus.DEVICE_TIME_STATUS_OK, record.getDeviceTimeStatus());

    Position outdated = new Position("teltonika");
    outdated.setOutdated(true);
    outdated.set("io1", 0);
    assertFalse(messages.record(raw, 0, outdated).hasPosition(), "байршилгүй бичлэг");
  }

  @Test
  void wialonIgnParamBecomesIgnition() {
    Messages messages = Teltonika.messages();
    Frame frame = new Frame(new byte[] {1}, Instant.now(), 0, "p", "t".repeat(32), "1.2.3.4:5");
    var raw = messages.raw(frame, "wialon", Teltonika.IMEI, null);

    Position on = new Position("wialon");
    on.set("ign", 1.0);
    var record = messages.record(raw, 0, on);
    assertTrue(record.hasIgnition());
    assertTrue(record.getIgnition());
    assertEquals(1.0, record.getParamsOrThrow("ign").getDoubleValue(), "параметр хэвээр");

    Position off = new Position("wialon");
    off.set("ign", 0.0);
    assertFalse(messages.record(raw, 0, off).getIgnition());

    Position none = new Position("wialon");
    assertFalse(messages.record(raw, 0, none).hasIgnition(), "ign байхгүй бол тодорхойгүй");

    // Бусад протоколд `ign` нэртэй дурын параметрийг асаалт гэж үзэхгүй.
    Position other = new Position("teltonika");
    other.set("ign", 1.0);
    var teltonika = messages.raw(frame, "teltonika", Teltonika.IMEI, null);
    assertFalse(messages.record(teltonika, 0, other).hasIgnition());
  }

  @Test
  void networkIsKeptInParams() {
    Position position = new Position("teltonika");
    position.setNetwork(new Network(CellTower.from(428, 99, 1234, 56789L)));
    Messages messages = Teltonika.messages();
    Frame frame = new Frame(new byte[] {1}, Instant.now(), 0, "p", "t".repeat(32), "1.2.3.4:5");
    var record =
        messages.record(messages.raw(frame, "teltonika", Teltonika.IMEI, null), 0, position);
    String network = record.getParamsOrThrow(Messages.NETWORK_PARAM).getStringValue();
    assertTrue(network.contains("56789") && network.contains("428"), network);
  }

  @Test
  void invalidCoordinatesAreDetected() {
    Position position = new Position("teltonika");
    assertTrue(Messages.hasValidCoordinates(position));
    position.setLatitude(Double.NaN);
    assertFalse(Messages.hasValidCoordinates(position));
  }

  @Test
  void detailIsTruncatedOnCharacterBoundary() {
    String detail = "ж".repeat(1000); // 2000 байт
    String truncated = Messages.truncate(detail);
    assertTrue(truncated.getBytes(StandardCharsets.UTF_8).length <= 1024);
    assertTrue(detail.startsWith(truncated));
  }

  @Test
  void packetIdIsUuidV7() {
    long millis = Instant.parse("2026-12-13T10:00:00Z").toEpochMilli();
    UUID id = Ids.uuidV7(millis);
    assertEquals(7, id.version());
    assertEquals(2, id.variant());
    assertEquals(millis, id.getMostSignificantBits() >>> 16);
    assertEquals(32, Ids.traceId().length());
  }

  @Test
  void decoderVersionMatchesVendoredCommit() throws IOException {
    String upstream = Files.readString(Path.of("traccar/upstream.txt"));
    String commit = upstream.lines().filter(l -> l.startsWith("commit ")).findFirst().orElseThrow();
    assertEquals("traccar-" + commit.substring(7, 14), Main.DECODER_VERSION);
  }
}
