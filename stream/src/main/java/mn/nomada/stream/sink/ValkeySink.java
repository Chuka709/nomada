package mn.nomada.stream.sink;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.google.protobuf.InvalidProtocolBufferException;
import io.valkey.AbstractPipeline;
import io.valkey.UnifiedJedis;
import io.valkey.exceptions.JedisNoScriptException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import mn.nomada.schemas.telemetry.v1.ParamValue;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.Records;
import mn.nomada.stream.Stats;
import mn.nomada.stream.quality.QualityFilter;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.jspecify.annotations.Nullable;

/**
 * {@code telemetry.clean} → Valkey: unit бүрийн сүүлийн төлөв (docs/15 «API ба кэш», M01 {@code
 * units_state}).
 *
 * <ul>
 *   <li>{@code unit_state:{tenant}:unit} hash: {@code pos} (JSON) + {@code device_ms} — зөвхөн
 *       чанар OK байршлаар, {@code device_time} нь хадгалснаас шинэ бол (хар хайрцгийн хуучин цэг
 *       дарахгүй); {@code seen_ms} — хамгийн сүүлийн server_time (ямар ч бичлэг); {@code
 *       nofix_from}, {@code nofix_ms} — сүүлийн байршлаас хойших GPS дохиогүй эхний ба сүүлийн
 *       бичлэгийн төхөөрөмжийн цаг, байршил сэргэхэд арилна.
 *   <li>{@code unit_params:{tenant}:unit} hash — тоон параметр бүрийн сүүлийн утга, хэмжсэн цагтай
 *       нь (мэдрэгч, ADR-0025 §3): талбар {@code 1<нэр>} (асаалттай эсвэл тодорхойгүй), {@code
 *       0<нэр>} (унтраалттай), утга {@code <мс>:<тоо>}. Чанар муутай байршилтай бичлэгийн параметр
 *       ч хүчинтэй.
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
      local n = math.floor((#ARGV - 5) / 2)
      if n > 0 then
        local names = {}
        for i = 1, n do names[i] = ARGV[4 + 2 * i] end
        local old = redis.call('HMGET', KEYS[3], unpack(names))
        local room = tonumber(ARGV[5]) - redis.call('HLEN', KEYS[3])
        local set = {}
        for i = 1, n do
          local newer = false
          if old[i] then
            newer = tonumber(ARGV[3]) > (tonumber(string.match(old[i], '^(-?%d+):')) or -1)
          elseif room > 0 then
            newer = true
            room = room - 1
          end
          if newer then
            set[#set + 1] = names[i]
            set[#set + 1] = ARGV[3] .. ':' .. ARGV[5 + 2 * i]
          end
        end
        if #set > 0 then redis.call('HSET', KEYS[3], unpack(set)) end
      end
      if ARGV[4] == '' then return -1 end
      local cur = tonumber(redis.call('HGET', KEYS[1], 'device_ms') or '-1')
      local lost = redis.call('HMGET', KEYS[1], 'nofix_from', 'nofix_ms')
      local from, last = tonumber(lost[1] or '-1'), tonumber(lost[2] or '-1')
      if ARGV[4] == 'nofix' then
        local t = tonumber(ARGV[3])
        if t > cur then
          if from <= cur or t < from then redis.call('HSET', KEYS[1], 'nofix_from', ARGV[3]) end
          if t > last then redis.call('HSET', KEYS[1], 'nofix_ms', ARGV[3]) end
        end
        return -1
      end
      if tonumber(ARGV[3]) <= cur then return 0 end
      redis.call('HSET', KEYS[1], 'device_ms', ARGV[3], 'pos', ARGV[4])
      if last >= 0 and tonumber(ARGV[3]) >= last then
        redis.call('HDEL', KEYS[1], 'nofix_from', 'nofix_ms')
      elseif from >= 0 and tonumber(ARGV[3]) >= from then
        redis.call('HSET', KEYS[1], 'nofix_from', lost[2])
      end
      return 1
      """;

  /**
   * Нэг машинд хадгалах талбарын дээд тоо: санамсаргүй нэр илгээдэг төхөөрөмж санах ойг дүүргэхгүй.
   */
  static final int MAX_FIELDS = 1_000;

  /** Байршлын оронд: GPS дохиогүй бичлэг. */
  private static final String NO_FIX = "nofix";

  /** Нэг бичлэгээс авах параметрийн дээд тоо (Lua-гийн {@code unpack}-ийн хязгаараас доогуур). */
  static final int MAX_PARAMS = 500;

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

  public static String paramsKey(String tenant, String unit) {
    return "unit_params:{" + tenant + "}:" + unit;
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
                List.of(
                    stateKey(r.getTenantId(), r.getUnitId()),
                    tenantKey(r.getTenantId()),
                    paramsKey(r.getTenantId(), r.getUnitId())),
                arguments(r, good)));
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

  private static List<String> arguments(TelemetryRecord r, boolean good) {
    List<String> args = new ArrayList<>(5 + 2 * r.getParamsCount());
    args.add(r.getUnitId());
    args.add(Long.toString(Records.instant(r.getServerTime()).toEpochMilli()));
    args.add(Long.toString(Records.effectiveTime(r).toEpochMilli()));
    args.add(good ? position(r) : QualityFilter.lostFix(r) ? NO_FIX : "");
    args.add(Integer.toString(MAX_FIELDS));
    String prefix = r.hasIgnition() && !r.getIgnition() ? "0" : "1";
    int taken = 0;
    for (Map.Entry<String, ParamValue> e : r.getParamsMap().entrySet()) {
      String value = number(e.getValue());
      if (value != null && taken++ < MAX_PARAMS) {
        args.add(prefix + e.getKey());
        args.add(value);
      }
    }
    return args;
  }

  /** ClickHouse-ийн {@code params_float}, {@code params_int}-д орох утгууд л (ClickHouseRows). */
  private static @Nullable String number(ParamValue v) {
    return switch (v.getKindCase()) {
      case DOUBLE_VALUE ->
          Double.isFinite(v.getDoubleValue()) ? Double.toString(v.getDoubleValue()) : null;
      case INT64_VALUE -> Long.toString(v.getInt64Value());
      case UINT64_VALUE -> v.getUint64Value() >= 0 ? Long.toString(v.getUint64Value()) : null;
      case BOOL_VALUE -> v.getBoolValue() ? "1" : "0";
      default -> null;
    };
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
