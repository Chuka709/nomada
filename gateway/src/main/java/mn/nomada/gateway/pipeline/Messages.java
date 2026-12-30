package mn.nomada.gateway.pipeline;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.google.protobuf.ByteString;
import com.google.protobuf.Timestamp;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Date;
import java.util.Map;
import mn.nomada.gateway.registry.RegisteredDevice;
import mn.nomada.schemas.device.v1.CommandResultStatus;
import mn.nomada.schemas.device.v1.DeviceCommand;
import mn.nomada.schemas.device.v1.DeviceCommandResult;
import mn.nomada.schemas.device.v1.DeviceConnection;
import mn.nomada.schemas.telemetry.v1.DeviceTimeStatus;
import mn.nomada.schemas.telemetry.v1.ParamValue;
import mn.nomada.schemas.telemetry.v1.RawPacket;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.schemas.telemetry.v1.Transport;
import mn.nomada.schemas.telemetry.v1.UndecodedPacket;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.jspecify.annotations.Nullable;
import org.traccar.model.Network;
import org.traccar.model.Position;

/** Traccar-ийн {@link Position} → Protobuf гэрээ (schemas/proto/nomada/telemetry/v1). */
public final class Messages {

  static final String WIALON = "wialon";

  /** Wialon IPS-ийн асаалтын параметр (Traccar атрибутын нэр жижиг үсгээр). */
  static final String WIALON_IGNITION = "ign";

  /** docs/12 «Төхөөрөмжийн цаг»: үүнээс илүү урагш бол FUTURE. */
  static final Duration MAX_FUTURE = Duration.ofMinutes(10);

  /** Үүнээс хуучин бол TOO_OLD (хар хайрцагт удаан хадгалсан ч жилээс илүүгүй). */
  static final Duration MAX_AGE = Duration.ofDays(366);

  private static final double KNOTS_TO_KMH = 1.852;
  private static final int MAX_DETAIL_BYTES = 1024;

  /**
   * Traccar-ийн {@link Network} (cell tower, Wi-Fi) атрибут биш тусдаа талбарт — params-д JSON-оор.
   */
  static final String NETWORK_PARAM = "network";

  private static final ObjectMapper JSON = new ObjectMapper();

  private final String site;
  private final String gatewayInstance;
  private final String decoderVersion;

  public Messages(String site, String gatewayInstance, String decoderVersion) {
    this.site = site;
    this.gatewayInstance = gatewayInstance;
    this.decoderVersion = decoderVersion;
  }

  RawPacket raw(
      Frame frame, String protocol, String identifier, @Nullable RegisteredDevice device) {
    RawPacket.Builder raw =
        RawPacket.newBuilder()
            .setPacketId(frame.packetId())
            .setDeviceIdentifier(identifier)
            .setProtocol(protocol)
            .setTransport(Transport.TRANSPORT_TCP)
            .setPayload(ByteString.copyFrom(frame.payload()))
            .setReceivedAt(timestamp(frame.receivedAt()))
            .setGatewayInstance(gatewayInstance)
            .setSite(site)
            .setRemoteAddress(frame.remoteAddress())
            .setTraceId(frame.traceId());
    if (device != null) {
      raw.setTenantId(device.tenantId()).setUnitId(device.unitId());
    }
    return raw.build();
  }

  UndecodedPacket undecoded(RawPacket raw, UndecodedReason reason, String detail) {
    return UndecodedPacket.newBuilder()
        .setRaw(raw)
        .setReason(reason)
        .setDetail(truncate(detail))
        .setDecoderVersion(decoderVersion)
        .setFailedAt(timestamp(Instant.now()))
        .build();
  }

  DeviceCommandResult commandResult(
      DeviceCommand command, CommandResultStatus status, String response, String error) {
    return DeviceCommandResult.newBuilder()
        .setCommandId(command.getCommandId())
        .setTenantId(command.getTenantId())
        .setUnitId(command.getUnitId())
        .setDeviceIdentifier(command.getDeviceIdentifier())
        .setStatus(status)
        .setAt(timestamp(Instant.now()))
        .setResponse(truncate(response, CommandDelivery.MAX_RESPONSE_BYTES))
        .setError(truncate(error, CommandDelivery.MAX_ERROR_BYTES))
        .setGatewayInstance(gatewayInstance)
        .setSite(site)
        .build();
  }

  DeviceConnection.Builder connection(RegisteredDevice device) {
    return DeviceConnection.newBuilder()
        .setTenantId(device.tenantId())
        .setUnitId(device.unitId())
        .setDeviceIdentifier(device.identifier())
        .setGatewayInstance(gatewayInstance)
        .setSite(site);
  }

  static boolean hasValidCoordinates(Position position) {
    if (position.getOutdated()) {
      return true; // байршилгүй бичлэг — координатыг шалгахгүй
    }
    double lat = position.getLatitude();
    double lon = position.getLongitude();
    return Double.isFinite(lat)
        && Double.isFinite(lon)
        && Math.abs(lat) <= 90
        && Math.abs(lon) <= 180;
  }

  TelemetryRecord record(RawPacket raw, int index, Position position) {
    Instant serverTime = toInstant(raw.getReceivedAt());
    Instant deviceTime = deviceTime(position, serverTime);
    TelemetryRecord.Builder record =
        TelemetryRecord.newBuilder()
            .setTenantId(raw.getTenantId())
            .setUnitId(raw.getUnitId())
            .setPacketId(raw.getPacketId())
            .setRecordIndex(index)
            .setProtocol(raw.getProtocol())
            .setDeviceTime(timestamp(deviceTime))
            .setServerTime(raw.getReceivedAt())
            .setDeviceTimeStatus(timeStatus(deviceTime, serverTime))
            .setTraceId(raw.getTraceId());
    if (!position.getOutdated()) {
      mn.nomada.schemas.telemetry.v1.Position.Builder pos =
          mn.nomada.schemas.telemetry.v1.Position.newBuilder()
              .setLatitude(position.getLatitude())
              .setLongitude(position.getLongitude())
              .setAltitudeM(position.getAltitude())
              .setSpeedKmh(position.getSpeed() * KNOTS_TO_KMH)
              .setCourseDeg(((int) Math.round(position.getCourse()) % 360 + 360) % 360)
              .setValid(position.getValid());
      if (position.getAttributes().get(Position.KEY_SATELLITES) instanceof Number sat) {
        pos.setSatellites(sat.intValue());
      }
      if (position.getAttributes().get(Position.KEY_HDOP) instanceof Number hdop) {
        pos.setHdop(hdop.doubleValue());
      }
      record.setPosition(pos);
    }
    if (position.getAttributes().get(Position.KEY_IGNITION) instanceof Boolean ignition) {
      record.setIgnition(ignition);
    } else if (WIALON.equals(raw.getProtocol())
        && position.getAttributes().get(WIALON_IGNITION) instanceof Number ign) {
      // Traccar-ийн Wialon IPS decoder параметрийг нэрээр нь л хадгалдаг. Асаалт нь `ign` (0/1);
      // параметр өөрөө params-д хэвээр үлдэнэ.
      record.setIgnition(ign.doubleValue() != 0);
    }
    // Түүхий параметрийг хэзээ ч хаяхгүй (дүрэм №2): Traccar-ийн бүх атрибут, өгсөн нэрээр.
    for (Map.Entry<String, Object> attribute : position.getAttributes().entrySet()) {
      ParamValue value = param(attribute.getValue());
      if (value != null) {
        record.putParams(attribute.getKey(), value);
      }
    }
    Network network = position.getNetwork();
    if (network != null) {
      record.putParams(
          NETWORK_PARAM, ParamValue.newBuilder().setStringValue(json(network)).build());
    }
    return record.build();
  }

  static DeviceTimeStatus timeStatus(Instant deviceTime, Instant serverTime) {
    if (deviceTime.isAfter(serverTime.plus(MAX_FUTURE))) {
      return DeviceTimeStatus.DEVICE_TIME_STATUS_FUTURE;
    }
    if (deviceTime.isBefore(serverTime.minus(MAX_AGE))) {
      return DeviceTimeStatus.DEVICE_TIME_STATUS_TOO_OLD;
    }
    return DeviceTimeStatus.DEVICE_TIME_STATUS_OK;
  }

  private static Instant deviceTime(Position position, Instant fallback) {
    @Nullable Date time = position.getFixTime();
    if (time == null) {
      time = position.getDeviceTime();
    }
    return time != null ? time.toInstant() : fallback;
  }

  static @Nullable ParamValue param(@Nullable Object value) {
    ParamValue.Builder param = ParamValue.newBuilder();
    if (value == null) {
      return null;
    } else if (value instanceof Boolean b) {
      param.setBoolValue(b);
    } else if (value instanceof Byte
        || value instanceof Short
        || value instanceof Integer
        || value instanceof Long) {
      param.setInt64Value(((Number) value).longValue());
    } else if (value instanceof Number n) {
      param.setDoubleValue(n.doubleValue());
    } else if (value instanceof byte[] bytes) {
      param.setBytesValue(ByteString.copyFrom(bytes));
    } else {
      param.setStringValue(value.toString());
    }
    return param.build();
  }

  private static String json(Network network) {
    try {
      return JSON.writeValueAsString(network);
    } catch (JsonProcessingException e) {
      return "{\"error\":\"" + e.getOriginalMessage() + "\"}";
    }
  }

  static Timestamp timestamp(Instant instant) {
    return Timestamp.newBuilder()
        .setSeconds(instant.getEpochSecond())
        .setNanos(instant.getNano())
        .build();
  }

  static Instant toInstant(Timestamp timestamp) {
    return Instant.ofEpochSecond(timestamp.getSeconds(), timestamp.getNanos());
  }

  static String truncate(String detail) {
    return truncate(detail, MAX_DETAIL_BYTES);
  }

  static String truncate(String detail, int maxBytes) {
    byte[] bytes = detail.getBytes(StandardCharsets.UTF_8);
    if (bytes.length <= maxBytes) {
      return detail;
    }
    // UTF-8 тэмдэгтийг дундуур нь таслахгүй.
    int end = maxBytes;
    while (end > 0 && (bytes[end] & 0xC0) == 0x80) {
      end--;
    }
    return new String(bytes, 0, end, StandardCharsets.UTF_8);
  }
}
