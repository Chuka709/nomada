package mn.nomada.stream.sink;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.google.protobuf.InvalidProtocolBufferException;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.Records;
import mn.nomada.stream.Stats;
import mn.nomada.stream.groups.UnitGroups;
import mn.nomada.stream.quality.QualityFilter;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * {@code telemetry.clean} → Centrifugo: tenant-ийн {@code units:<tenant>} ба машины бүлэг бүрийн
 * (өвөг бүлгүүдийг оруулаад) {@code groups:<tenant>:<group>} суваг руу бодит цагийн байршил
 * (docs/02 5-р алхам, docs/15 {@code publish_latency}, ADR-0011). Бүлгийн гишүүнчлэл {@link
 * UnitGroups}-ээс; тэр бэлэн биш бол бүлгийн суваг руу илгээхгүй (fail-closed).
 *
 * <ul>
 *   <li>Зөвхөн чанар OK байршил; багц дотор unit бүрийн хамгийн шинэ ({@code device_time}) нэг цэг.
 *   <li>Tenant бүрд нэг publication: {@code {"positions":[{unit_id, lat, lon, …}]}} (≤ {@link
 *       #MAX_PER_MESSAGE}); бүх tenant-ийг нэг HTTP {@code /api/batch} дуудлагаар.
 *   <li>{@code server_time} нь {@code maxAge}-ээс хуучин цэгийг алгасна: Centrifugo/sink сэргэсний
 *       дараа хуримтлагдсан түүхийг дахин тархаахгүй — клиент эхний төлөвийг Valkey-ээс авна, хар
 *       хайрцгийн хуучин цэг газрын зургийн «одоо»-д хамаарахгүй.
 * </ul>
 *
 * Сүлжээ, timeout, HTTP ≠ 200 — шидэж, бүх багцыг дахин (at-least-once; клиент unit бүрийн {@code
 * device_time}-аар хуучныг үл тооно). Нэг командын алдаа (суваг, namespace) — лог, тоолуур, дахин
 * оролдохгүй (partition түгжигдэхгүй).
 */
public final class CentrifugoSink implements BatchingConsumer.Handler {

  private static final Logger LOG = LoggerFactory.getLogger(CentrifugoSink.class);
  private static final ObjectMapper JSON = new ObjectMapper();

  /** Centrifugo-гийн нэг мессежийн хэмжээг (~200 байт × 500 ≈ 100 КБ) хязгаарлана. */
  static final int MAX_PER_MESSAGE = 500;

  public static final String NAMESPACE = "units";

  /** Бүлгийн сувгийн namespace (ADR-0011). API-ийн токен олгогчтой ижил нэр. */
  public static final String GROUPS_NAMESPACE = "groups";

  private final CentrifugoClient client;
  private final Duration maxAge;
  private final Clock clock;
  private final Stats stats;
  private final @Nullable UnitGroups groups;

  public CentrifugoSink(
      String baseUrl, String apiKey, Duration timeout, Duration maxAge, Clock clock, Stats stats) {
    this(baseUrl, apiKey, timeout, maxAge, clock, stats, null);
  }

  /** {@code groups == null} — бүлгийн суваг унтраалттай. */
  public CentrifugoSink(
      String baseUrl,
      String apiKey,
      Duration timeout,
      Duration maxAge,
      Clock clock,
      Stats stats,
      @Nullable UnitGroups groups) {
    this.client = new CentrifugoClient(baseUrl, apiKey, timeout);
    this.maxAge = maxAge;
    this.clock = clock;
    this.stats = stats;
    this.groups = groups;
  }

  /** Tenant-ийн суваг. Клиент энд зөвхөн JWT-д заасан бол нэвтэрнэ (docs/05). */
  public static String channel(String tenant) {
    // UUID том/жижиг үсэг ялгахгүй — токен олгогчтой нэг нэр байхаар жижиг үсгээр.
    return NAMESPACE + ":" + tenant.toLowerCase(Locale.ROOT);
  }

  /** Бүлгийн суваг: {@code groups:<tenant>:<group>} (жижиг үсгээр). */
  public static String groupChannel(String tenant, String group) {
    return GROUPS_NAMESPACE
        + ":"
        + tenant.toLowerCase(Locale.ROOT)
        + ":"
        + group.toLowerCase(Locale.ROOT);
  }

  @Override
  public void handle(List<ConsumerRecord<String, byte[]>> batch) throws Exception {
    long now = clock.millis();
    long oldest = now - maxAge.toMillis();
    // tenant → (unit → хамгийн шинэ бичлэг); оролтын дараалал хадгалагдана.
    Map<String, Map<String, TelemetryRecord>> latest = new LinkedHashMap<>();
    // GPS дохиогүй бичлэгүүд: байршлыг солихгүй, «GPS-гүй» төлөвт л хэрэгтэй.
    Map<String, Map<String, TelemetryRecord>> lost = new LinkedHashMap<>();
    int old = 0;
    for (ConsumerRecord<String, byte[]> record : batch) {
      TelemetryRecord r = parse(record.value());
      if (r == null
          || (r.getQuality() != PositionQuality.POSITION_QUALITY_OK && !QualityFilter.lostFix(r))
          || r.getUnitId().isEmpty()
          || !validTenant(r.getTenantId())) {
        continue;
      }
      if (Records.instant(r.getServerTime()).toEpochMilli() < oldest) {
        old++;
        continue;
      }
      (QualityFilter.lostFix(r) ? lost : latest)
          .computeIfAbsent(r.getTenantId(), t -> new LinkedHashMap<>())
          .merge(
              r.getUnitId(),
              r,
              (a, b) -> Records.effectiveTime(b).isAfter(Records.effectiveTime(a)) ? b : a);
    }
    stats.rtOld.add(old);
    if (latest.isEmpty() && lost.isEmpty()) {
      return;
    }

    // Суваг → байршлууд: эхлээд tenant-ийн, дараа нь бүлгийн (ижил байршил бүлэг бүрт).
    Map<String, List<TelemetryRecord>> channels = new LinkedHashMap<>();
    Map<String, List<TelemetryRecord>> groupChannels = new LinkedHashMap<>();
    UnitGroups g = groups;
    if (g != null && !g.ready()) {
      stats.rtGroupsNotReady.increment();
      g = null;
    }
    for (Map.Entry<String, Map<String, TelemetryRecord>> tenant : latest.entrySet()) {
      channels.put(channel(tenant.getKey()), new ArrayList<>(tenant.getValue().values()));
      if (g != null) {
        for (TelemetryRecord r : tenant.getValue().values()) {
          for (String group : g.groupsOf(tenant.getKey(), r.getUnitId())) {
            groupChannels
                .computeIfAbsent(groupChannel(tenant.getKey(), group), k -> new ArrayList<>())
                .add(r);
          }
        }
      }
    }

    ArrayNode commands = JSON.createArrayNode();
    // Команд бүрийн байршлууд (tenant-ийн сувгийнх л) — амжилттай reply-тайг л тоолно; бүлгийнх
    // нь ижил байршлын хуулбар тул тоолуур, хоцролд давхар орохгүй.
    List<List<TelemetryRecord>> perCommand = new ArrayList<>();
    int groupCommands = 0;
    List<Map<String, List<TelemetryRecord>>> sets = List.of(channels, groupChannels);
    for (int s = 0; s < sets.size(); s++) {
      boolean isGroup = s == 1;
      for (Map.Entry<String, List<TelemetryRecord>> ch : sets.get(s).entrySet()) {
        List<TelemetryRecord> units = ch.getValue();
        for (int from = 0; from < units.size(); from += MAX_PER_MESSAGE) {
          ObjectNode publish = commands.addObject().putObject("publish");
          publish.put("channel", ch.getKey());
          ArrayNode positions = publish.putObject("data").putArray("positions");
          List<TelemetryRecord> chunk = new ArrayList<>();
          perCommand.add(isGroup ? List.of() : chunk);
          if (isGroup) {
            groupCommands++;
          }
          for (TelemetryRecord r :
              units.subList(from, Math.min(units.size(), from + MAX_PER_MESSAGE))) {
            ObjectNode node = ValkeySink.positionNode(r);
            node.put("unit_id", r.getUnitId());
            positions.add(node);
            chunk.add(r);
          }
        }
      }
    }
    // `positions` хоосон: `no_fix`-ийг мэддэггүй хуучин веб энэ мессежийг үл тооно.
    for (Map.Entry<String, Map<String, TelemetryRecord>> tenant : lost.entrySet()) {
      Map<String, List<TelemetryRecord>> targets = new LinkedHashMap<>();
      targets.put(channel(tenant.getKey()), new ArrayList<>(tenant.getValue().values()));
      if (g != null) {
        for (TelemetryRecord r : tenant.getValue().values()) {
          for (String group : g.groupsOf(tenant.getKey(), r.getUnitId())) {
            targets
                .computeIfAbsent(groupChannel(tenant.getKey(), group), k -> new ArrayList<>())
                .add(r);
          }
        }
      }
      for (Map.Entry<String, List<TelemetryRecord>> ch : targets.entrySet()) {
        List<TelemetryRecord> units = ch.getValue();
        for (int from = 0; from < units.size(); from += MAX_PER_MESSAGE) {
          ObjectNode publish = commands.addObject().putObject("publish");
          publish.put("channel", ch.getKey());
          ObjectNode data = publish.putObject("data");
          data.putArray("positions");
          ArrayNode noFix = data.putArray("no_fix");
          for (TelemetryRecord r :
              units.subList(from, Math.min(units.size(), from + MAX_PER_MESSAGE))) {
            ObjectNode node = noFix.addObject();
            node.put("unit_id", r.getUnitId());
            node.put("device_time", Records.effectiveTime(r).toString());
            node.put("server_time", Records.instant(r.getServerTime()).toString());
          }
          perCommand.add(List.of());
        }
      }
    }
    // Дээд түвшний алдаа, reply-ийн тоо таарахгүй бол шидэж, бүх багцыг дахин оролдоно.
    JsonNode replies = client.batch(commands);
    int errors = 0;
    String firstError = "";
    List<TelemetryRecord> published = new ArrayList<>();
    for (int i = 0; i < replies.size(); i++) {
      JsonNode error = replies.get(i).get("error");
      if (error != null) {
        if (errors++ == 0) {
          firstError = error.toString();
        }
      } else {
        published.addAll(perCommand.get(i));
      }
    }
    if (errors > 0) {
      LOG.warn("centrifugo: {}/{} publish татгалзагдлаа: {}", errors, commands.size(), firstError);
    }
    stats.rtErrors.add(errors);
    stats.rtMessages.add(commands.size() - errors);
    stats.rtGroupMessages.add(groupCommands);
    stats.rtPositions.add(published.size());
    long sent = clock.millis();
    for (TelemetryRecord r : published) {
      stats.recordRealtimeLatency(sent - Records.instant(r.getServerTime()).toEpochMilli());
    }
  }

  /** Сувгийн нэрэнд зөвхөн UUID (tenant_id нь registry-ээс; өөр тэмдэгт сувгийг эвдэнэ). */
  public static boolean validTenant(String tenant) {
    if (tenant.length() != 36) {
      return false;
    }
    try {
      return UUID.fromString(tenant).toString().equalsIgnoreCase(tenant);
    } catch (IllegalArgumentException e) {
      return false;
    }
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
