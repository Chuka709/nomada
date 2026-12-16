package mn.nomada.stream.sink;

import com.fasterxml.jackson.core.JsonFactory;
import com.fasterxml.jackson.core.JsonGenerator;
import com.google.protobuf.InvalidProtocolBufferException;
import java.io.IOException;
import java.io.OutputStream;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import mn.nomada.schemas.telemetry.v1.ParamValue;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.Records;
import mn.nomada.stream.dedupe.DedupeKey;
import mn.nomada.stream.dlq.Dlq;
import org.jspecify.annotations.Nullable;

/**
 * {@link TelemetryRecord} → ClickHouse {@code positions}-ийн JSONEachRow мөр
 * (db/clickhouse/migrations/*_positions*.sql).
 *
 * <ul>
 *   <li>{@code device_time}: тооцооны цаг ({@link Records#effectiveTime}); төхөөрөмжийн цаг
 *       итгэлгүй (FUTURE/TOO_OLD) бол түүнийг {@code params_int["device_time_raw_ms"]}-д хадгална.
 *   <li>params: double → float; int64, bool → int; uint64 (int64-д багтахгүй), string, bytes
 *       (base64) → str. Төгсгөлгүй double (NaN, ∞) → str.
 * </ul>
 */
public final class ClickHouseRows {

  public static final String TABLE = "positions";
  public static final String RAW_DEVICE_TIME = "device_time_raw_ms";

  private static final DateTimeFormatter TIME =
      DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss.SSS").withZone(ZoneOffset.UTC);
  private static final JsonFactory JSON = new JsonFactory();

  private ClickHouseRows() {}

  /** {@code telemetry.clean} → {@code positions}. */
  public static final RowFormat<TelemetryRecord> FORMAT =
      new RowFormat<>() {
        @Override
        public String table() {
          return TABLE;
        }

        @Override
        public TelemetryRecord parse(byte[] value) throws InvalidProtocolBufferException {
          return TelemetryRecord.parseFrom(value);
        }

        @Override
        public RowFormat.@Nullable Rejection invalid(TelemetryRecord r) {
          return valid(r)
              ? null
              : new RowFormat.Rejection(Dlq.Reason.INVALID_ID, "tenant/unit/packet ID UUID биш");
        }

        @Override
        public void write(TelemetryRecord r, OutputStream out) throws IOException {
          ClickHouseRows.write(r, out);
        }

        @Override
        public String describe(TelemetryRecord r) {
          return "unit="
              + r.getUnitId()
              + " packet="
              + r.getPacketId()
              + " index="
              + r.getRecordIndex();
        }
      };

  /** Мөр бичих боломжтой эсэх: UUID багана буруу бол ClickHouse бүх багцыг татгалзана. */
  public static boolean valid(TelemetryRecord r) {
    return uuid(r.getTenantId()) && uuid(r.getUnitId()) && uuid(r.getPacketId());
  }

  private static boolean uuid(String s) {
    if (s.length() != 36) {
      return false;
    }
    try {
      UUID.fromString(s);
      return true;
    } catch (IllegalArgumentException e) {
      return false;
    }
  }

  public static void write(TelemetryRecord r, OutputStream out) throws IOException {
    try (JsonGenerator g = JSON.createGenerator(out)) {
      g.configure(JsonGenerator.Feature.AUTO_CLOSE_TARGET, false);
      g.writeStartObject();
      g.writeStringField("tenant_id", r.getTenantId());
      g.writeStringField("unit_id", r.getUnitId());
      Instant effective = Records.effectiveTime(r);
      g.writeStringField("device_time", TIME.format(effective));
      g.writeStringField("server_time", TIME.format(Records.instant(r.getServerTime())));
      g.writeStringField("device_time_status", Records.status(r));
      g.writeStringField("protocol", r.getProtocol());
      g.writeStringField("packet_id", r.getPacketId());
      g.writeNumberField("record_index", Math.min(r.getRecordIndex(), 65_535));
      // UInt64 (ADR-0010): тэмдэггүйгээр.
      g.writeFieldName("dedupe_hash");
      g.writeNumber(Long.toUnsignedString(DedupeKey.contentHash(r)));
      g.writeBooleanField("has_position", r.hasPosition());
      var p = r.getPosition();
      g.writeNumberField("latitude", finiteOr(p.getLatitude(), 0));
      g.writeNumberField("longitude", finiteOr(p.getLongitude(), 0));
      nullableFloat(g, "altitude_m", p.hasAltitudeM(), p.getAltitudeM());
      nullableFloat(g, "speed_kmh", p.hasSpeedKmh(), p.getSpeedKmh());
      if (p.hasCourseDeg()) {
        g.writeNumberField("course_deg", Math.min(p.getCourseDeg(), 65_535));
      } else {
        g.writeNullField("course_deg");
      }
      if (p.hasSatellites()) {
        g.writeNumberField("satellites", Math.min(p.getSatellites(), 255));
      } else {
        g.writeNullField("satellites");
      }
      nullableFloat(g, "hdop", p.hasHdop(), p.getHdop());
      g.writeBooleanField("valid", r.hasPosition() && p.getValid());
      g.writeStringField("quality", quality(r.getQuality()));
      if (r.hasIgnition()) {
        g.writeBooleanField("ignition", r.getIgnition());
      } else {
        g.writeNullField("ignition");
      }
      writeParams(g, r, effective);
      g.writeStringField("trace_id", r.getTraceId());
      g.writeEndObject();
    }
    out.write('\n');
  }

  static String quality(PositionQuality q) {
    String name = q.name();
    String prefix = "POSITION_QUALITY_";
    return name.startsWith(prefix) ? name.substring(prefix.length()) : name;
  }

  private static void writeParams(JsonGenerator g, TelemetryRecord r, Instant effective)
      throws IOException {
    Map<String, Double> floats = new TreeMap<>();
    Map<String, Long> ints = new TreeMap<>();
    Map<String, String> strs = new TreeMap<>();
    for (Map.Entry<String, ParamValue> e : r.getParamsMap().entrySet()) {
      ParamValue v = e.getValue();
      String k = e.getKey();
      switch (v.getKindCase()) {
        case DOUBLE_VALUE -> {
          double d = v.getDoubleValue();
          if (Double.isFinite(d)) {
            floats.put(k, d);
          } else {
            strs.put(k, Double.toString(d));
          }
        }
        case INT64_VALUE -> ints.put(k, v.getInt64Value());
        case UINT64_VALUE -> {
          long u = v.getUint64Value();
          if (u >= 0) {
            ints.put(k, u);
          } else {
            strs.put(k, Long.toUnsignedString(u));
          }
        }
        case BOOL_VALUE -> ints.put(k, v.getBoolValue() ? 1L : 0L);
        case STRING_VALUE -> strs.put(k, v.getStringValue());
        case BYTES_VALUE ->
            strs.put(k, Base64.getEncoder().encodeToString(v.getBytesValue().toByteArray()));
        case KIND_NOT_SET -> {}
      }
    }
    if (r.hasDeviceTime() && !effective.equals(Records.instant(r.getDeviceTime()))) {
      ints.put(RAW_DEVICE_TIME, Records.instant(r.getDeviceTime()).toEpochMilli());
    }
    g.writeObjectFieldStart("params_float");
    for (var e : floats.entrySet()) {
      g.writeNumberField(e.getKey(), e.getValue());
    }
    g.writeEndObject();
    g.writeObjectFieldStart("params_int");
    for (var e : ints.entrySet()) {
      g.writeNumberField(e.getKey(), e.getValue());
    }
    g.writeEndObject();
    g.writeObjectFieldStart("params_str");
    for (var e : strs.entrySet()) {
      g.writeStringField(e.getKey(), e.getValue());
    }
    g.writeEndObject();
  }

  private static void nullableFloat(JsonGenerator g, String field, boolean has, double value)
      throws IOException {
    if (has && Double.isFinite(value)) {
      g.writeNumberField(field, value);
    } else {
      g.writeNullField(field);
    }
  }

  private static double finiteOr(double value, double fallback) {
    return Double.isFinite(value) ? value : fallback;
  }
}
