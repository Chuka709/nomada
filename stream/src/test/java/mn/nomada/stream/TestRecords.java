package mn.nomada.stream;

import com.google.protobuf.Timestamp;
import java.time.Instant;
import java.util.UUID;
import mn.nomada.schemas.telemetry.v1.DeviceTimeStatus;
import mn.nomada.schemas.telemetry.v1.Position;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;

/** Тестийн бичлэг. */
public final class TestRecords {

  public static final String TENANT = "11111111-1111-4111-8111-111111111111";
  public static final String UNIT = "22222222-2222-4222-8222-222222222222";
  public static final Instant T0 = Instant.parse("2026-12-14T03:00:00Z");

  private TestRecords() {}

  public static Timestamp ts(Instant i) {
    return Timestamp.newBuilder().setSeconds(i.getEpochSecond()).setNanos(i.getNano()).build();
  }

  /** Улаанбаатар орчим, {@code seconds} секундэд, хүчинтэй fix. */
  public static TelemetryRecord.Builder at(long seconds, double lat, double lon) {
    Instant device = T0.plusSeconds(seconds);
    return TelemetryRecord.newBuilder()
        .setTenantId(TENANT)
        .setUnitId(UNIT)
        .setPacketId(UUID.randomUUID().toString())
        .setProtocol("h02")
        .setDeviceTime(ts(device))
        .setServerTime(ts(device.plusMillis(300)))
        .setDeviceTimeStatus(DeviceTimeStatus.DEVICE_TIME_STATUS_OK)
        .setPosition(
            Position.newBuilder()
                .setLatitude(lat)
                .setLongitude(lon)
                .setSpeedKmh(40)
                .setCourseDeg(90)
                .setSatellites(9)
                .setValid(true))
        .setTraceId(UUID.randomUUID().toString());
  }

  public static TelemetryRecord.Builder at(long seconds) {
    return at(seconds, 47.9184, 106.9177);
  }
}
