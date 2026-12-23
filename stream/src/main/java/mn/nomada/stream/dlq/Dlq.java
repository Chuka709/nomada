package mn.nomada.stream.dlq;

import java.nio.charset.StandardCharsets;
import org.apache.kafka.common.header.Headers;
import org.apache.kafka.common.header.internals.RecordHeaders;

/**
 * Stream-ийн DLQ ({@code stream.dlq}, docs/12 «Хортой мессеж stream-ийг зогсоох»). Value нь эх
 * мессежийн байт өөрчлөлтгүй, түлхүүр нь эх түлхүүр; шалтгаан, эх байршил нь header-т. Decoder/код
 * зассаны дараа эх topic руу дахин нийтлэх боломжтой (replay).
 */
public final class Dlq {

  /** Бүх DLQ header-ийн угтвар. */
  public static final String PREFIX = "dlq.";

  /** Header: аль шатанд алгассан ({@link Stage}). */
  public static final String STAGE = "dlq.stage";

  /** Header: шалтгааны код ({@link Reason}). */
  public static final String REASON = "dlq.reason";

  /** Header: дэлгэрэнгүй (алдааны мессеж, ≤ 500 тэмдэгт). */
  public static final String DETAIL = "dlq.detail";

  /** Header: эх topic, partition, offset. */
  public static final String SOURCE_TOPIC = "dlq.source.topic";

  public static final String SOURCE_PARTITION = "dlq.source.partition";
  public static final String SOURCE_OFFSET = "dlq.source.offset";

  /** Header: DLQ-д бичсэн цаг (UTC epoch мс). */
  public static final String AT_MS = "dlq.at_ms";

  /** Алгассан шат. */
  public enum Stage {
    DEDUPE("dedupe"),
    CLICKHOUSE("clickhouse"),
    /** Командын үр дүн → PostgreSQL (ADR-0015). */
    COMMAND_STATUS("command_status"),
    /** Анхааруулга → PostgreSQL (ADR-0019). */
    ALERTS("alerts"),
    /** Маршрутын цэгт ирсэн, явсан → PostgreSQL (ADR-0021). */
    ROUTES("routes");

    final String value;

    Stage(String value) {
      this.value = value;
    }
  }

  /** Шалтгааны код — тоолох, шүүх тогтмол утга. */
  public enum Reason {
    /** Protobuf задрахгүй. */
    PROTOBUF("protobuf"),
    /** tenant/unit/packet ID UUID биш. */
    INVALID_ID("invalid_id"),
    /** Бусад бичих боломжгүй утга (заавал талбар алга, хэт том) — дахин оролдоход өөрчлөгдөхгүй. */
    INVALID("invalid"),
    /** ClickHouse мөрийг татгалзсан (HTTP 400). */
    REJECTED("rejected");

    final String value;

    Reason(String value) {
      this.value = value;
    }
  }

  private static final int MAX_DETAIL = 500;

  private Dlq() {}

  /** DLQ-ийн header-ууд. Эх байршил мэдэгдэхгүй бол (−1, хоосон) бичихгүй. */
  public static Headers headers(
      Stage stage,
      Reason reason,
      String detail,
      String sourceTopic,
      int sourcePartition,
      long sourceOffset,
      long nowMs) {
    RecordHeaders h = new RecordHeaders();
    add(h, STAGE, stage.value);
    add(h, REASON, reason.value);
    add(h, DETAIL, detail.length() > MAX_DETAIL ? detail.substring(0, MAX_DETAIL) : detail);
    if (!sourceTopic.isEmpty()) {
      add(h, SOURCE_TOPIC, sourceTopic);
    }
    if (sourcePartition >= 0) {
      add(h, SOURCE_PARTITION, Integer.toString(sourcePartition));
    }
    if (sourceOffset >= 0) {
      add(h, SOURCE_OFFSET, Long.toString(sourceOffset));
    }
    add(h, AT_MS, Long.toString(nowMs));
    return h;
  }

  private static void add(Headers h, String key, String value) {
    h.add(key, value.getBytes(StandardCharsets.UTF_8));
  }
}
