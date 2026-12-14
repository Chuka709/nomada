package mn.nomada.stream;

import com.google.protobuf.Timestamp;
import java.time.Instant;
import mn.nomada.schemas.telemetry.v1.DeviceTimeStatus;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;

/** {@link TelemetryRecord}-ийн нийтлэг тооцоо. */
public final class Records {

  private Records() {}

  public static Instant instant(Timestamp ts) {
    return Instant.ofEpochSecond(ts.getSeconds(), ts.getNanos());
  }

  /**
   * Тооцоонд ашиглах цаг (дүрэм №4, docs/12 «Төхөөрөмжийн цаг»): төхөөрөмжийн цаг ирээдүйд эсвэл
   * хэт хуучин (эвдэрсэн цаг, GPS week rollover) бол {@code server_time}. Статус нь хадгалагдана.
   */
  public static Instant effectiveTime(TelemetryRecord record) {
    DeviceTimeStatus status = record.getDeviceTimeStatus();
    boolean untrusted =
        status == DeviceTimeStatus.DEVICE_TIME_STATUS_FUTURE
            || status == DeviceTimeStatus.DEVICE_TIME_STATUS_TOO_OLD
            || !record.hasDeviceTime();
    return instant(untrusted ? record.getServerTime() : record.getDeviceTime());
  }

  /** {@code DEVICE_TIME_STATUS_OK} → {@code OK}. */
  public static String status(TelemetryRecord record) {
    String name = record.getDeviceTimeStatus().name();
    String prefix = "DEVICE_TIME_STATUS_";
    return name.startsWith(prefix) ? name.substring(prefix.length()) : name;
  }
}
