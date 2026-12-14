package mn.nomada.stream.dedupe;

import static mn.nomada.stream.TestRecords.at;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;

import java.util.UUID;
import mn.nomada.schemas.telemetry.v1.DeviceTimeStatus;
import mn.nomada.schemas.telemetry.v1.ParamValue;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.TestRecords;
import org.junit.jupiter.api.Test;

class DedupeKeyTest {

  private static ParamValue d(double v) {
    return ParamValue.newBuilder().setDoubleValue(v).build();
  }

  @Test
  void retransmitHasSameKey() {
    TelemetryRecord first = at(0).putParams("adc1", d(12.5)).putParams("io_239", d(1)).build();
    // ACK алдагдаж дахин илгээсэн: шинэ пакет, server_time, trace, record_index, статус.
    TelemetryRecord again =
        first.toBuilder()
            .setPacketId(UUID.randomUUID().toString())
            .setRecordIndex(7)
            .setServerTime(TestRecords.ts(TestRecords.T0.plusSeconds(3600)))
            .setDeviceTimeStatus(DeviceTimeStatus.DEVICE_TIME_STATUS_TOO_OLD)
            .setTraceId("other")
            .setQuality(mn.nomada.schemas.telemetry.v1.PositionQuality.POSITION_QUALITY_JUMP)
            .clearParams()
            .putParams("io_239", d(1))
            .putParams("adc1", d(12.5))
            .build();
    assertEquals(DedupeKey.of(first), DedupeKey.of(again));
  }

  @Test
  void differentContentOrTimeOrUnitHasDifferentKey() {
    TelemetryRecord base = at(0).putParams("adc1", d(12.5)).build();
    assertNotEquals(
        DedupeKey.of(base), DedupeKey.of(base.toBuilder().putParams("adc1", d(12.6)).build()));
    assertNotEquals(DedupeKey.of(base), DedupeKey.of(at(1).putParams("adc1", d(12.5)).build()));
    assertNotEquals(
        DedupeKey.of(base),
        DedupeKey.of(base.toBuilder().setUnitId(UUID.randomUUID().toString()).build()));
    assertNotEquals(DedupeKey.of(base), DedupeKey.of(base.toBuilder().setIgnition(true).build()));
  }
}
