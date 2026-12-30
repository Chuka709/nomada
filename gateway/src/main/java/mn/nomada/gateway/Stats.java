package mn.nomada.gateway;

import io.micrometer.core.instrument.FunctionCounter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import java.time.Duration;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.LongAdder;
import org.HdrHistogram.Histogram;
import org.HdrHistogram.Recorder;
import org.jspecify.annotations.Nullable;

/**
 * Gateway-ийн тоолуур. {@code gateway_ack_latency} (docs/15: хүлээн авах → Kafka ack → ACK, төсөв
 * 150 мс) нь фрейм уншсанаас төхөөрөмжид ACK бичих хүртэл.
 */
public final class Stats {

  public final AtomicInteger connections = new AtomicInteger();

  /** Kafka-гийн баталгааг хүлээж буй фрейм (graceful shutdown үүнийг тэглэхийг хүлээнэ). */
  public final AtomicInteger inFlight = new AtomicInteger();

  public final LongAdder frames = new LongAdder();
  public final LongAdder records = new LongAdder();
  public final LongAdder acked = new LongAdder();
  public final LongAdder undecoded = new LongAdder();
  public final LongAdder kafkaFailures = new LongAdder();
  public final LongAdder droppedAcks = new LongAdder();

  /** GPRS команд (ADR-0015): Kafka-д SENT бичигдээд сокет руу илгээсэн, хариутай, алдаатай. */
  public final LongAdder commandsSent = new LongAdder();

  public final LongAdder commandsResponded = new LongAdder();
  public final LongAdder commandsFailed = new LongAdder();

  /** Холболтын түүхийн бичигдээгүй мэдээ (ADR-0046). Телеметрт нөлөөгүй. */
  public final LongAdder connectionEventsDropped = new LongAdder();

  private final Recorder ackLatency = new Recorder(TimeUnit.SECONDS.toMicros(120), 3);
  private final Histogram total = new Histogram(TimeUnit.SECONDS.toMicros(120), 3);
  private @Nullable Histogram recycled;

  /** Prometheus-ийн histogram ({@link #bindTo}); холбоогүй бол зөвхөн логийн HdrHistogram. */
  private volatile @Nullable Timer ackTimer;

  public void recordAckLatency(long nanos) {
    ackLatency.recordValue(Math.min(TimeUnit.NANOSECONDS.toMicros(nanos), 120_000_000L));
    Timer timer = ackTimer;
    if (timer != null) {
      timer.record(nanos, TimeUnit.NANOSECONDS);
    }
  }

  /**
   * Тоолуурыг Prometheus-д гаргана. {@code gateway_ack_latency_seconds}-ийн bucket-д docs/15-ын
   * төсөв (150 мс) яг орно: {@code le="0.15"} bucket-ийн хувь нь төсөвт багтсан ACK.
   */
  public void bindTo(MeterRegistry registry) {
    Gauge.builder("gateway.connections", connections, AtomicInteger::get)
        .description("Нээлттэй TCP холболт")
        .register(registry);
    Gauge.builder("gateway.inflight", inFlight, AtomicInteger::get)
        .description("Kafka-гийн баталгааг хүлээж буй фрейм")
        .register(registry);
    counter(registry, "gateway.frames", frames, "Уншсан фрейм");
    counter(registry, "gateway.records", records, "Decode хийсэн бичлэг");
    counter(registry, "gateway.acked", acked, "Kafka-д бичигдээд ACK илгээсэн фрейм");
    counter(registry, "gateway.undecoded", undecoded, "raw.undecoded руу орсон пакет");
    counter(registry, "gateway.kafka.failures", kafkaFailures, "Kafka-д бичиж чадаагүй (ACK-гүй)");
    counter(
        registry, "gateway.dropped.acks", droppedAcks, "Холболт хаагдсаны улмаас явуулаагүй ACK");
    counter(registry, "gateway.commands.sent", commandsSent, "Төхөөрөмж рүү илгээсэн команд");
    counter(
        registry, "gateway.commands.responded", commandsResponded, "Хариу ирсэн команд (≤ 5 мин)");
    counter(registry, "gateway.commands.failed", commandsFailed, "Илгээж чадаагүй команд");
    counter(
        registry,
        "gateway.connection.events.dropped",
        connectionEventsDropped,
        "Холболтын түүхийн бичигдээгүй мэдээ");
    ackTimer =
        Timer.builder("gateway.ack.latency")
            .description(
                "Фрейм уншсанаас Kafka acks=all-ийн дараа ACK бичих хүртэл (docs/15: 150 мс)")
            .serviceLevelObjectives(Duration.ofMillis(150))
            .publishPercentileHistogram()
            .minimumExpectedValue(Duration.ofMillis(1))
            .maximumExpectedValue(Duration.ofMinutes(2))
            .register(registry);
  }

  private static void counter(MeterRegistry registry, String name, LongAdder adder, String help) {
    FunctionCounter.builder(name, adder, LongAdder::sum).description(help).register(registry);
  }

  /** Сүүлийн дуудлагаас хойших ба нийт хоцрогдол (нэг урсгалаас дуудна). */
  public synchronized String snapshot() {
    Histogram interval = interval();
    return String.format(
        "холболт=%d фрейм=%d бичлэг=%d ack=%d undecoded=%d kafka_алдаа=%d хаягдсан_ack=%d"
            + " хүлээгдэж=%d ack_мс p50=%.1f p99=%.1f max=%.1f (нийт p99=%.1f)",
        connections.get(),
        frames.sum(),
        records.sum(),
        acked.sum(),
        undecoded.sum(),
        kafkaFailures.sum(),
        droppedAcks.sum(),
        inFlight.get(),
        interval.getValueAtPercentile(50) / 1000.0,
        interval.getValueAtPercentile(99) / 1000.0,
        interval.getMaxValue() / 1000.0,
        total.getValueAtPercentile(99) / 1000.0);
  }

  public synchronized double totalPercentileMillis(double percentile) {
    interval();
    return total.getValueAtPercentile(percentile) / 1000.0;
  }

  /** Recorder-ийн interval-ыг авч нийтэд нэмнэ (дахин ашиглах histogram нь өмнөх дуудлагынх). */
  private Histogram interval() {
    Histogram interval =
        recycled == null
            ? ackLatency.getIntervalHistogram()
            : ackLatency.getIntervalHistogram(recycled);
    recycled = interval;
    total.add(interval);
    return interval;
  }
}
