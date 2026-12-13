package mn.nomada.sim.client;

import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.LongAdder;
import org.HdrHistogram.Histogram;
import org.HdrHistogram.Recorder;

/** Олон event loop-оос зэрэг шинэчлэгдэх тоолуур, ACK хүлээх хугацааны гистограм. */
public final class Stats {
  final LongAdder generated = new LongAdder();
  final LongAdder acked = new LongAdder();
  final LongAdder dropped = new LongAdder();
  final LongAdder packetsSent = new LongAdder();
  final LongAdder connected = new LongAdder();
  final LongAdder connects = new LongAdder();
  final LongAdder connectFailures = new LongAdder();
  final LongAdder disconnects = new LongAdder();
  final LongAdder ackTimeouts = new LongAdder();
  final LongAdder ackMismatches = new LongAdder();
  final LongAdder loginRejected = new LongAdder();
  final LongAdder late = new LongAdder();
  final LongAdder malformedSent = new LongAdder();
  final LongAdder malformedAccepted = new LongAdder();
  final LongAdder malformedRejected = new LongAdder();
  final LongAdder malformedUnanswered = new LongAdder();
  final LongAdder disrupted = new LongAdder();

  /** Тасарсны дараа дахин нэвтэрсэн (gateway нэвтрэлтийг хүлээж авсан) төхөөрөмж. */
  final LongAdder rejoined = new LongAdder();

  /** Тасарсны дараа дахин нэвтэрч, хар хайрцгаа анх удаа бүрэн хоосолсон төхөөрөмж. */
  final LongAdder flushed = new LongAdder();

  /** Пакет илгээснээс ACK ирэх хүртэл, микросекундээр (1 цаг хүртэл). */
  private final Recorder ackLatency = new Recorder(TimeUnit.HOURS.toMicros(1), 3);

  private final Histogram total = new Histogram(TimeUnit.HOURS.toMicros(1), 3);

  void recordAckLatency(long nanos) {
    ackLatency.recordValue(
        Math.min(TimeUnit.NANOSECONDS.toMicros(nanos), total.getHighestTrackableValue()));
  }

  /** Сүүлийн дуудлагаас хойших интервал; нийт гистограмд нэмнэ. Нэг thread-ээс дуудна. */
  synchronized Histogram interval() {
    Histogram h = ackLatency.getIntervalHistogram();
    total.add(h);
    return h;
  }

  synchronized Histogram total() {
    total.add(ackLatency.getIntervalHistogram());
    return total.copy();
  }

  /** Хар хайрцагт (төхөөрөмжийн санах ойд) ACK хүлээж буй бичлэг. */
  long buffered() {
    return generated.sum() - acked.sum() - dropped.sum();
  }
}
