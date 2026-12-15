package mn.nomada.stream;

import java.util.EnumMap;
import java.util.Locale;
import java.util.Map;
import java.util.StringJoiner;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.LongAdder;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import org.HdrHistogram.Histogram;
import org.HdrHistogram.Recorder;

/** Тоолуур ба latency (docs/15 «Хурдны төсөв»): лог руу үе үе бичнэ. */
public final class Stats {

  private static final long MAX_MS = TimeUnit.MINUTES.toMillis(10);

  public final LongAdder forwarded = new LongAdder();
  public final LongAdder duplicates = new LongAdder();
  public final LongAdder invalid = new LongAdder();

  /** DLQ (stream.dlq) руу бичсэн мессеж — бүх шат. */
  public final LongAdder dlq = new LongAdder();

  public final LongAdder chRows = new LongAdder();
  public final LongAdder chSkipped = new LongAdder();
  public final LongAdder chBatches = new LongAdder();
  public final LongAdder liveUpdated = new LongAdder();
  public final LongAdder liveStale = new LongAdder();
  public final LongAdder rtPositions = new LongAdder();
  public final LongAdder rtMessages = new LongAdder();
  public final LongAdder rtOld = new LongAdder();
  public final LongAdder rtErrors = new LongAdder();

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
  }

  public void recordProcessLatency(long millis) {
    processLatency.recordValue(Math.max(0, Math.min(millis, MAX_MS)));
  }

  public void recordRealtimeLatency(long millis) {
    realtimeLatency.recordValue(Math.max(0, Math.min(millis, MAX_MS)));
  }

  public void recordInsertLatency(long millis) {
    insertLatency.recordValue(Math.max(0, Math.min(millis, MAX_MS)));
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
