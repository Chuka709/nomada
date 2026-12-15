package mn.nomada.stream.dlq;

import java.nio.charset.StandardCharsets;
import java.util.Optional;
import java.util.Set;
import mn.nomada.stream.Topics;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.header.Header;
import org.apache.kafka.common.header.Headers;
import org.apache.kafka.common.header.internals.RecordHeaders;
import org.jspecify.annotations.Nullable;

/**
 * {@code stream.dlq}-ийн мессежийг эх topic руу буцаах дүрэм (docs/12 «засварын дараа дахин
 * боловсруулах»). Kafka-гүй цэвэр логик — {@link DlqReplayCommand} ашиглана.
 */
public final class DlqReplay {

  /** Буцааж бичиж болох topic — header-ээс ирсэн дурын topic руу бичихгүй. */
  public static final Set<String> ALLOWED_TARGETS =
      Set.of(Topics.TELEMETRY_DECODED, Topics.TELEMETRY_CLEAN);

  /** Header: аль DLQ мессежээс буцаасан ({@code stream.dlq/<partition>/<offset>}). */
  public static final String REPLAYED_FROM = "replayed_from";

  /** Шүүлтүүр; {@code null} = бүгд. Цаг нь {@code dlq.at_ms}-ээр (UTC epoch мс), [since, until). */
  public record Filter(
      @Nullable String stage, @Nullable String reason, long sinceMs, long untilMs) {

    public static Filter all() {
      return new Filter(null, null, 0, Long.MAX_VALUE);
    }

    boolean matches(Headers headers) {
      if (stage != null && !stage.equals(header(headers, Dlq.STAGE))) {
        return false;
      }
      if (reason != null && !reason.equals(header(headers, Dlq.REASON))) {
        return false;
      }
      if (sinceMs <= 0 && untilMs == Long.MAX_VALUE) {
        return true; // хугацааны шүүлтүүргүй — dlq.at_ms-гүй мессежийг ч оруулна
      }
      long at = parseLong(header(headers, Dlq.AT_MS), -1);
      return at >= sinceMs && at < untilMs;
    }
  }

  private DlqReplay() {}

  /**
   * Шүүлтүүрт таарч, эх topic нь зөвшөөрөгдсөн бол буцаах бичлэг. Value, key нь DLQ-д байгаа эх
   * байт; {@code dlq.*} header-ийг хасч, {@link #REPLAYED_FROM}-ийг нэмнэ.
   */
  public static Optional<ProducerRecord<String, byte[]>> replay(
      ConsumerRecord<String, byte[]> dead, Filter filter) {
    if (dead.value() == null || !filter.matches(dead.headers())) {
      return Optional.empty();
    }
    String target = header(dead.headers(), Dlq.SOURCE_TOPIC);
    if (target == null || !ALLOWED_TARGETS.contains(target)) {
      return Optional.empty();
    }
    RecordHeaders headers = new RecordHeaders();
    for (Header h : dead.headers()) {
      if (!h.key().startsWith(Dlq.PREFIX) && !h.key().equals(REPLAYED_FROM)) {
        headers.add(h);
      }
    }
    headers.add(
        REPLAYED_FROM,
        (dead.topic() + "/" + dead.partition() + "/" + dead.offset())
            .getBytes(StandardCharsets.UTF_8));
    return Optional.of(new ProducerRecord<>(target, null, dead.key(), dead.value(), headers));
  }

  public static @Nullable String header(Headers headers, String key) {
    Header h = headers.lastHeader(key);
    return h == null || h.value() == null ? null : new String(h.value(), StandardCharsets.UTF_8);
  }

  private static long parseLong(@Nullable String s, long fallback) {
    if (s == null) {
      return fallback;
    }
    try {
      return Long.parseLong(s);
    } catch (NumberFormatException e) {
      return fallback;
    }
  }
}
