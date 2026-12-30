package mn.nomada.stream;

import io.micrometer.core.instrument.FunctionCounter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import java.time.Duration;
import java.util.EnumMap;
import java.util.Locale;
import java.util.Map;
import java.util.StringJoiner;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.LongAdder;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import org.HdrHistogram.Histogram;
import org.HdrHistogram.Recorder;
import org.jspecify.annotations.Nullable;

/** Тоолуур ба latency (docs/15 «Хурдны төсөв»): лог руу үе үе бичнэ. */
public final class Stats {

  private static final long MAX_MS = TimeUnit.MINUTES.toMillis(10);

  public final LongAdder forwarded = new LongAdder();
  public final LongAdder duplicates = new LongAdder();
  public final LongAdder invalid = new LongAdder();

  /** DLQ (stream.dlq) руу бичсэн мессеж — бүх шат. */
  public final LongAdder dlq = new LongAdder();

  /** ClickHouse sink-ийн тоолуур (хүснэгт бүрт). */
  public record Sink(LongAdder rows, LongAdder skipped, LongAdder batches) {
    Sink() {
      this(new LongAdder(), new LongAdder(), new LongAdder());
    }
  }

  /** {@code positions}. */
  public final Sink positions = new Sink();

  /** {@code raw_packets} (M08). */
  public final Sink rawPackets = new Sink();

  /** {@code undecoded_packets} (M08). */
  public final Sink undecodedPackets = new Sink();

  /** {@code device_connections} (ADR-0046). */
  public final Sink connections = new Sink();

  public final LongAdder chRows = positions.rows();
  public final LongAdder chSkipped = positions.skipped();
  public final LongAdder chBatches = positions.batches();
  public final LongAdder liveUpdated = new LongAdder();
  public final LongAdder liveStale = new LongAdder();
  public final LongAdder rtPositions = new LongAdder();
  public final LongAdder rtMessages = new LongAdder();
  public final LongAdder rtOld = new LongAdder();
  public final LongAdder rtErrors = new LongAdder();

  /** Командын үр дүн (ADR-0015): PostgreSQL-д шилжилт хийсэн, давтагдсан/хуучирсан, команд алга. */
  public final LongAdder commandResultsApplied = new LongAdder();

  public final LongAdder commandResultsStale = new LongAdder();
  public final LongAdder commandResultsUnknown = new LongAdder();

  /** Бүлгийн сувгийн publish (амжилттай эсэхээс үл хамааран). */
  public final LongAdder rtGroupMessages = new LongAdder();

  /** unit.groups бэлэн биш үед бүлгийн сувгийг алгассан багц (fail-closed). */
  public final LongAdder rtGroupsNotReady = new LongAdder();

  /** Gateway хүлээн авснаас Centrifugo-д publish хийх хүртэл, мс (docs/15: publish_latency). */
  private final Recorder realtimeLatency = new Recorder(MAX_MS, 3);

  private final Map<PositionQuality, LongAdder> quality = new EnumMap<>(PositionQuality.class);

  /** Gateway хүлээн авснаас (server_time) Valkey-д бичих хүртэл, мс (docs/15: publish_latency). */
  private final Recorder liveLatency = new Recorder(MAX_MS, 3);

  /**
   * Gateway хүлээн авснаас (server_time) stream боловсруулах хүртэл, мс (docs/15:
   * stream_process_latency).
   */
  private final Recorder processLatency = new Recorder(MAX_MS, 3);

  /** Эхэлснээс хойшхи нийт (line() бүрт interval-ыг нэмнэ). */
  private final Histogram liveTotal = new Histogram(MAX_MS, 3);

  /** ClickHouse-ийн нэг багцын insert, мс. */
  private final Recorder insertLatency = new Recorder(MAX_MS, 3);

  public Stats() {
    for (PositionQuality q : PositionQuality.values()) {
      if (q != PositionQuality.UNRECOGNIZED) {
        quality.put(q, new LongAdder());
      }
    }
  }

  public void quality(PositionQuality q) {
    LongAdder adder = quality.get(q);
    if (adder != null) {
      adder.increment();
    }
  }

  /** {@code "OK"}, {@code "JUMP"} гэх мэт. */
  public long qualityCount(String name) {
    LongAdder adder = quality.get(PositionQuality.valueOf("POSITION_QUALITY_" + name));
    return adder == null ? 0 : adder.sum();
  }

  public void recordLiveLatency(long millis) {
    liveLatency.recordValue(Math.max(0, Math.min(millis, MAX_MS)));
    Timers t = timers;
    record(t == null ? null : t.valkey(), millis);
  }

  public void recordProcessLatency(long millis) {
    processLatency.recordValue(Math.max(0, Math.min(millis, MAX_MS)));
    Timers t = timers;
    record(t == null ? null : t.process(), millis);
  }

  public void recordRealtimeLatency(long millis) {
    realtimeLatency.recordValue(Math.max(0, Math.min(millis, MAX_MS)));
    Timers t = timers;
    record(t == null ? null : t.centrifugo(), millis);
  }

  public void recordInsertLatency(long millis) {
    insertLatency.recordValue(Math.max(0, Math.min(millis, MAX_MS)));
    Timers t = timers;
    record(t == null ? null : t.insert(), millis);
  }

  private static void record(@Nullable Timer timer, long millis) {
    if (timer != null) {
      // Цагийн зөрүүгээр сөрөг гарвал 0 (HdrHistogram-тай адил).
      timer.record(Math.max(0, Math.min(millis, MAX_MS)), TimeUnit.MILLISECONDS);
    }
  }

  /** {@link #bindTo}-ийн дараа л бичигдэнэ; тест болон холбоогүй үед зөвхөн лог. */
  private volatile @Nullable Timers timers;

  private record Timers(Timer process, Timer valkey, Timer centrifugo, Timer insert) {}

  /**
   * Prometheus-д гаргана (docs/15 «Хурдны төсөв»). Бүх хоцрогдол gateway хүлээн авснаас
   * (server_time) тоологдоно, тиймээс SLO bucket нь төсвийн <b>хуримтлагдсан</b> утга: gateway 150
   * мс + stream 300 мс = 450 мс, + publish 100 мс = 550 мс, төгсгөл хүртэл 2 сек.
   */
  public void bindTo(MeterRegistry registry) {
    counter(
        registry, "stream.forwarded", forwarded, "Давхардалгүй, telemetry.clean руу дамжуулсан");
    counter(registry, "stream.duplicates", duplicates, "Давхардал (хаясан)");
    counter(registry, "stream.invalid", invalid, "Задрахгүй мессеж");
    counter(registry, "stream.dlq", dlq, "stream.dlq руу бичсэн (бүх шат)");
    counter(
        registry,
        "stream.command.results.applied",
        commandResultsApplied,
        "Командын үр дүн PostgreSQL-д төлөв шилжүүлсэн");
    counter(
        registry,
        "stream.command.results.stale",
        commandResultsStale,
        "Командын үр дүн давтагдсан/хуучирсан (өөрчлөөгүй)");
    counter(
        registry,
        "stream.command.results.unknown",
        commandResultsUnknown,
        "Командын үр дүн: команд PostgreSQL-д алга");
    counter(registry, "stream.clickhouse.rows", chRows, "ClickHouse-д бичсэн мөр");
    counter(registry, "stream.clickhouse.skipped", chSkipped, "ClickHouse-д бичээгүй (DLQ)");
    counter(registry, "stream.clickhouse.batches", chBatches, "ClickHouse-ийн insert багц");
    counter(registry, "stream.clickhouse.raw.rows", rawPackets.rows(), "raw_packets-д бичсэн мөр");
    counter(
        registry,
        "stream.clickhouse.raw.skipped",
        rawPackets.skipped(),
        "raw_packets-д бичээгүй (DLQ)");
    counter(
        registry,
        "stream.clickhouse.undecoded.rows",
        undecodedPackets.rows(),
        "undecoded_packets-д бичсэн мөр");
    counter(
        registry,
        "stream.clickhouse.undecoded.skipped",
        undecodedPackets.skipped(),
        "undecoded_packets-д бичээгүй (DLQ)");
    counter(
        registry,
        "stream.clickhouse.connections.rows",
        connections.rows(),
        "device_connections-д бичсэн мөр");
    counter(
        registry,
        "stream.clickhouse.connections.skipped",
        connections.skipped(),
        "device_connections-д бичээгүй (DLQ)");
    counter(registry, "stream.valkey.updated", liveUpdated, "Valkey-ийн төлөв шинэчилсэн");
    counter(registry, "stream.valkey.stale", liveStale, "Хуучин байршил (Valkey-д бичээгүй)");
    counter(registry, "stream.centrifugo.positions", rtPositions, "Centrifugo-д явуулсан байршил");
    counter(
        registry, "stream.centrifugo.messages", rtMessages, "Centrifugo publish (tenant суваг)");
    counter(registry, "stream.centrifugo.old", rtOld, "Хэт хуучин тул явуулаагүй байршил");
    counter(registry, "stream.centrifugo.errors", rtErrors, "Centrifugo publish-ийн алдаа");
    counter(registry, "stream.centrifugo.group.messages", rtGroupMessages, "Бүлгийн суваг publish");
    counter(
        registry,
        "stream.centrifugo.groups.not.ready",
        rtGroupsNotReady,
        "unit.groups бэлэн биш тул алгассан багц");
    quality.forEach((q, adder) ->
        FunctionCounter.builder("stream.position.quality", adder, LongAdder::sum)
            .description("Байршлын чанарын ангилал")
            .tag(
                "quality",
                q.name().substring("POSITION_QUALITY_".length()).toLowerCase(Locale.ROOT))
            .register(registry));
    timers =
        new Timers(
            latency(registry, "stream.process.latency", null, Duration.ofMillis(450)),
            latency(registry, "stream.publish.latency", "valkey", Duration.ofMillis(550)),
            latency(registry, "stream.publish.latency", "centrifugo", Duration.ofMillis(550)),
            Timer.builder("stream.clickhouse.insert.latency")
                .description("ClickHouse-ийн нэг багцын insert")
                .publishPercentileHistogram()
                .minimumExpectedValue(Duration.ofMillis(1))
                .maximumExpectedValue(Duration.ofMinutes(10))
                .register(registry));
  }

  private static Timer latency(
      MeterRegistry registry, String name, @Nullable String sink, Duration budget) {
    Timer.Builder builder =
        Timer.builder(name)
            .description(
                "Gateway хүлээн авснаас (server_time) хойш; SLO bucket = хуримтлагдсан төсөв")
            .serviceLevelObjectives(budget, Duration.ofSeconds(2))
            .publishPercentileHistogram()
            .minimumExpectedValue(Duration.ofMillis(1))
            .maximumExpectedValue(Duration.ofMinutes(10));
    if (sink != null) {
      builder = builder.tag("sink", sink);
    }
    return builder.register(registry);
  }

  private static void counter(MeterRegistry registry, String name, LongAdder adder, String help) {
    FunctionCounter.builder(name, adder, LongAdder::sum).description(help).register(registry);
  }

  public synchronized String line() {
    var live = liveLatency.getIntervalHistogram();
    liveTotal.add(live);
    var insert = insertLatency.getIntervalHistogram();
    var process = processLatency.getIntervalHistogram();
    var realtime = realtimeLatency.getIntervalHistogram();
    StringJoiner q = new StringJoiner(" ");
    quality.forEach((k, v) -> {
      if (v.sum() > 0) {
        q.add(k.name().substring("POSITION_QUALITY_".length()) + "=" + v.sum());
      }
    });
    return String.format(
        Locale.ROOT,
        "dedupe: дамжуулсан=%d давхардал=%d задрахгүй=%d dlq=%d server→stream_мс p99=%d | чанар: %s | clickhouse: мөр=%d"
            + " алгассан=%d багц=%d insert_мс p99=%d | valkey: шинэчилсэн=%d хуучин=%d"
            + " server→valkey_мс p50=%d p99=%d max=%d (нийт p99=%d max=%d)"
            + " | centrifugo: байршил=%d мессеж=%d хуучирсан=%d алдаа=%d server→centrifugo_мс"
            + " p50=%d p99=%d бүлгийн_мессеж=%d бүлэг_бэлэн_биш=%d",
        forwarded.sum(),
        duplicates.sum(),
        invalid.sum(),
        dlq.sum(),
        process.getValueAtPercentile(99),
        q,
        chRows.sum(),
        chSkipped.sum(),
        chBatches.sum(),
        insert.getValueAtPercentile(99),
        liveUpdated.sum(),
        liveStale.sum(),
        live.getValueAtPercentile(50),
        live.getValueAtPercentile(99),
        live.getMaxValue(),
        liveTotal.getValueAtPercentile(99),
        liveTotal.getMaxValue(),
        rtPositions.sum(),
        rtMessages.sum(),
        rtOld.sum(),
        rtErrors.sum(),
        realtime.getValueAtPercentile(50),
        realtime.getValueAtPercentile(99),
        rtGroupMessages.sum(),
        rtGroupsNotReady.sum());
  }
}
