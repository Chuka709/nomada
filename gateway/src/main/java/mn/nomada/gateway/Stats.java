package mn.nomada.gateway;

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

  private final Recorder ackLatency = new Recorder(TimeUnit.SECONDS.toMicros(120), 3);
  private final Histogram total = new Histogram(TimeUnit.SECONDS.toMicros(120), 3);
  private @Nullable Histogram recycled;

  public void recordAckLatency(long nanos) {
    ackLatency.recordValue(Math.min(TimeUnit.NANOSECONDS.toMicros(nanos), 120_000_000L));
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
