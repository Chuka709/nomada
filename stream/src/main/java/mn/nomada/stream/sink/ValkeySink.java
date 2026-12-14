package mn.nomada.stream.sink;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.google.protobuf.InvalidProtocolBufferException;
import io.valkey.AbstractPipeline;
import io.valkey.UnifiedJedis;
import io.valkey.exceptions.JedisNoScriptException;
import java.util.ArrayList;
import java.util.List;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.Records;
import mn.nomada.stream.Stats;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.jspecify.annotations.Nullable;

/**
 * {@code telemetry.clean} → Valkey: unit бүрийн сүүлийн төлөв (docs/15 «API ба кэш», M01 {@code
 * units_state}).
 *
 * <ul>
 *   <li>{@code unit_state:{tenant}:unit} hash: {@code pos} (JSON) + {@code device_ms} — зөвхөн
 *       чанар OK байршлаар, {@code device_time} нь хадгалснаас шинэ бол (хар хайрцгийн хуучин цэг
 *       дарахгүй); {@code seen_ms} — хамгийн сүүлийн server_time (ямар ч бичлэг).
 *   <li>{@code tenant_units:{tenant}} set — tenant-ийн unit-ууд.
 * </ul>
 *
 * Lua нь харьцуулалт + бичилтийг атомаар хийдэг тул дахин боловсруулалт (at-least-once) idempotent.
 * {@code {tenant}} hash tag: cluster-д нэг tenant-ийн түлхүүрүүд нэг slot-д (Lua олон түлхүүртэй).
 */
public final class ValkeySink implements BatchingConsumer.Handler {

  static final String SCRIPT =
      """
      redis.call('SADD', KEYS[2], ARGV[1])
      local seen = tonumber(redis.call('HGET', KEYS[1], 'seen_ms') or '-1')
      if tonumber(ARGV[2]) > seen then redis.call('HSET', KEYS[1], 'seen_ms', ARGV[2]) end
      if ARGV[4] == '' then return -1 end
      local cur = tonumber(redis.call('HGET', KEYS[1], 'device_ms') or '-1')
      if tonumber(ARGV[3]) <= cur then return 0 end
      redis.call('HSET', KEYS[1], 'device_ms', ARGV[3], 'pos', ARGV[4])
      return 1
      """;

  private static final ObjectMapper JSON = new ObjectMapper();

  private final UnifiedJedis valkey;
  private final Stats stats;

  /** Эхний багцад ачаална: эхлэхэд Valkey унтарсан байсан ч процесс асна (docs/12). */
  private @Nullable String sha;

  public ValkeySink(UnifiedJedis valkey, Stats stats) {
    this.valkey = valkey;
    this.stats = stats;
  }

  public static String stateKey(String tenant, String unit) {
    return "unit_state:{" + tenant + "}:" + unit;
  }

  public static String tenantKey(String tenant) {
    return "tenant_units:{" + tenant + "}";
  }

  @Override
  public void handle(List<ConsumerRecord<String, byte[]>> batch) throws Exception {
    List<TelemetryRecord> records = new ArrayList<>(batch.size());
    for (ConsumerRecord<String, byte[]> record : batch) {
      TelemetryRecord telemetry = parse(record.value());
      if (telemetry != null
          && !telemetry.getTenantId().isEmpty()
          && !telemetry.getUnitId().isEmpty()) {
        records.add(telemetry);
      }
    }
    if (records.isEmpty()) {
      return;
    }
    String script = sha;
    if (script == null) {
      script = valkey.scriptLoad(SCRIPT);
      sha = script;
    }
    List<io.valkey.Response<Object>> responses = new ArrayList<>(records.size());
    try (AbstractPipeline pipeline = valkey.pipelined()) {
      for (TelemetryRecord r : records) {
        boolean good = r.getQuality() == PositionQuality.POSITION_QUALITY_OK;
        responses.add(
            pipeline.evalsha(
                script,
                List.of(stateKey(r.getTenantId(), r.getUnitId()), tenantKey(r.getTenantId())),
                List.of(
                    r.getUnitId(),
                    Long.toString(Records.instant(r.getServerTime()).toEpochMilli()),
                    Long.toString(Records.effectiveTime(r).toEpochMilli()),
                    good ? position(r) : "")));
      }
      pipeline.sync();
    }
    // Эхлээд бүх хариуг уншина: нэг нь алдаатай бол багц бүхэлдээ дахин оролдогдох тул тоолуурт
    // хагас үр дүн нэмэхгүй.
    List<Object> results = new ArrayList<>(responses.size());
    for (io.valkey.Response<Object> response : responses) {
      try {
        results.add(response.get());
      } catch (JedisNoScriptException e) {
        // Valkey дахин эхэлсэн (script cache хоосон) — дараагийн оролдлогод ачаална.
        sha = null;
        throw e;
      }
    }
    long now = System.currentTimeMillis();
    for (int i = 0; i < results.size(); i++) {
      if (results.get(i) instanceof Long code) {
        if (code == 1L) {
          stats.liveUpdated.increment();
        } else if (code == 0L) {
          stats.liveStale.increment();
        }
      }
      stats.recordLiveLatency(now - Records.instant(records.get(i).getServerTime()).toEpochMilli());
    }
  }

  static String position(TelemetryRecord r) {
    return positionNode(r).toString();
  }

  /** Газрын зурагт харуулах талбарууд — Valkey-ийн {@code pos} ба Centrifugo-гийн мессежид ижил. */
  static ObjectNode positionNode(TelemetryRecord r) {
    var p = r.getPosition();
    ObjectNode node = JSON.createObjectNode();
    node.put("lat", p.getLatitude());
    node.put("lon", p.getLongitude());
    if (p.hasSpeedKmh()) {
      node.put("speed_kmh", p.getSpeedKmh());
    }
    if (p.hasCourseDeg()) {
      node.put("course_deg", p.getCourseDeg());
    }
    if (p.hasAltitudeM()) {
      node.put("altitude_m", p.getAltitudeM());
    }
    if (p.hasSatellites()) {
      node.put("satellites", p.getSatellites());
    }
    if (r.hasIgnition()) {
      node.put("ignition", r.getIgnition());
    }
    node.put("device_time", Records.effectiveTime(r).toString());
    node.put("server_time", Records.instant(r.getServerTime()).toString());
    node.put("protocol", r.getProtocol());
    return node;
  }

  private static @Nullable TelemetryRecord parse(byte @Nullable [] value) {
    if (value == null) {
      return null;
    }
    try {
      return TelemetryRecord.parseFrom(value);
    } catch (InvalidProtocolBufferException e) {
      return null;
    }
  }
}
