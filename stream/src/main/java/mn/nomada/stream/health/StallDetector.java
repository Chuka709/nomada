package mn.nomada.stream.health;

import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import org.apache.kafka.common.TopicPartition;

/**
 * Consumer group гацсаныг илрүүлнэ: partition-д lag байгаа (end − committed &gt; 1) атлаа committed
 * offset {@code timeout}-оос удаан урагшлахгүй бол.
 *
 * <p>Kafka Streams-ийн зарим дотоод алдаа (жишээ нь state updater thread NPE-ээр унах)
 * KafkaStreams-ийг ERROR төлөвт оруулдаггүй — процесс «RUNNING» харагдсаар юу ч боловсруулахгүй.
 * Ийм үед процессыг зогсоож orchestrator-оор дахин эхлүүлэх нь цорын ганц сэргэлт (make dev-chaos
 * kafka, 2026-12-16).
 *
 * <p>Зөвхөн амжилттай ажиглалтын хоорондох хугацааг тоолно: Kafka хүрэхгүй үед ({@link #unknown()})
 * цаг зогсоно — Kafka буцаж ирмэгц stream сэргэх боломжтой байх ёстой, эс бөгөөс дахин эхлүүлэх нь
 * тус болохгүй. Committed offset-гүй partition-ийг алгасна (group хараахан уншаагүй).
 *
 * <p>Committed offset-оос хойших бичлэг retention-оор устсан бол ({@code committed < start}) унших
 * зүйлгүй: consumer байрлалаа шилжүүлсэн ч шинэ бичлэг иртэл commit хийдэггүй. Ийм partition-д анх
 * харсан end-ээс хойш ирсэн бичлэгийг л lag гэж тооцно — эс бөгөөс процессыг дуусашгүй дахин
 * эхлүүлнэ.
 */
public final class StallDetector {

  /** Нэг partition-ийн ажиглалт. */
  public record Offsets(long committed, long start, long end) {

    /** Хадгалагдаж буй, боловсруулаагүй бичлэг. */
    long lag() {
      return Math.max(0, end - Math.max(committed, start));
    }
  }

  private final Duration timeout;
  private final Map<TopicPartition, Long> lastCommitted = new HashMap<>();
  private final Map<TopicPartition, Long> stalledMillis = new HashMap<>();
  private final Map<TopicPartition, Long> expiredEnd = new HashMap<>();
  private long lastObservedAt = Long.MIN_VALUE;

  public StallDetector(Duration timeout) {
    if (timeout.isNegative() || timeout.isZero()) {
      throw new IllegalArgumentException("timeout эерэг байх ёстой: " + timeout);
    }
    this.timeout = timeout;
  }

  /**
   * Шинэ ажиглалт. Аль нэг partition {@code timeout}-оос удаан гацсан бол шалтгааныг буцаана.
   *
   * @param offsets group-ийн committed offset-тай partition бүрийн committed, эхлэл, end (LSO)
   * @param nowMillis одоогийн цаг (monotonic байх албагүй — сөрөг зөрүүг 0 гэж үзнэ)
   */
  public Optional<String> observe(Map<TopicPartition, Offsets> offsets, long nowMillis) {
    long elapsed = lastObservedAt == Long.MIN_VALUE ? 0 : Math.max(0, nowMillis - lastObservedAt);
    lastObservedAt = nowMillis;

    // Assignment өөрчлөгдсөн, topic устсан partition-ыг мартана.
    lastCommitted.keySet().retainAll(offsets.keySet());
    stalledMillis.keySet().retainAll(offsets.keySet());
    expiredEnd.keySet().retainAll(offsets.keySet());

    TopicPartition worst = null;
    long worstMillis = 0;
    for (Map.Entry<TopicPartition, Offsets> e : offsets.entrySet()) {
      TopicPartition tp = e.getKey();
      Offsets o = e.getValue();
      Long previous = lastCommitted.put(tp, o.committed());
      // > 1: transaction-оор бичигдсэн topic-ийн сүүлийн commit marker нэг offset эзэлдэг — гүйцсэн
      // read_committed consumer ч end − committed = 1 үлдэж болно (sink-ийн group-д ажиглагдсан).
      long from = o.committed();
      if (o.committed() < o.start()) {
        from = expiredEnd.computeIfAbsent(tp, k -> o.end());
      } else {
        expiredEnd.remove(tp);
      }
      boolean lagging = o.end() - from > 1;
      boolean progressed = previous == null || o.committed() != previous;
      if (!lagging || progressed) {
        stalledMillis.remove(tp);
        continue;
      }
      long stalled = stalledMillis.merge(tp, elapsed, Long::sum);
      if (stalled > worstMillis) {
        worst = tp;
        worstMillis = stalled;
      }
    }
    if (worst != null && worstMillis >= timeout.toMillis()) {
      Offsets o = offsets.get(worst);
      return Optional.of(
          String.format(
              "%s: committed=%d end=%d — %d сек урагшлаагүй (хязгаар %d сек)",
              worst,
              o == null ? -1 : o.committed(),
              o == null ? -1 : o.end(),
              worstMillis / 1000,
              timeout.toSeconds()));
    }
    return Optional.empty();
  }

  /** Kafka хүрэхгүй — дараагийн амжилттай ажиглалт хоорондох хугацааг тоолохгүй. */
  public void unknown() {
    lastObservedAt = Long.MIN_VALUE;
  }

  /**
   * Offset-оос гадуурх урагшлал (жишээ нь state store-ыг changelog-оос сэргээж буй) — бүх
   * partition-ийн гацалтын цагийг тэглэнэ. Эс бөгөөс удаан диск дээрх хэвийн сэргэлтийг гацалт гэж
   * буруу тасална.
   */
  public void progressElsewhere() {
    stalledMillis.clear();
  }
}
