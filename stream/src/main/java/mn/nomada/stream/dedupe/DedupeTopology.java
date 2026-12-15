package mn.nomada.stream.dedupe;

import com.google.protobuf.InvalidProtocolBufferException;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.Stats;
import mn.nomada.stream.Topics;
import mn.nomada.stream.dlq.Dlq;
import mn.nomada.stream.quality.QualityFilter;
import org.apache.kafka.common.header.Header;
import org.apache.kafka.common.header.Headers;
import org.apache.kafka.common.serialization.Serdes;
import org.apache.kafka.streams.StreamsBuilder;
import org.apache.kafka.streams.Topology;
import org.apache.kafka.streams.kstream.Consumed;
import org.apache.kafka.streams.kstream.KStream;
import org.apache.kafka.streams.kstream.Produced;
import org.apache.kafka.streams.processor.api.FixedKeyProcessor;
import org.apache.kafka.streams.processor.api.FixedKeyProcessorContext;
import org.apache.kafka.streams.processor.api.FixedKeyRecord;
import org.apache.kafka.streams.processor.api.Processor;
import org.apache.kafka.streams.processor.api.ProcessorContext;
import org.apache.kafka.streams.processor.api.Record;
import org.apache.kafka.streams.processor.api.RecordMetadata;
import org.apache.kafka.streams.state.KeyValueStore;
import org.apache.kafka.streams.state.Stores;
import org.apache.kafka.streams.state.WindowStore;
import org.apache.kafka.streams.state.WindowStoreIterator;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * {@code telemetry.decoded} → protobuf задлах (задрахгүй бол {@code stream.dlq}) → давхардал
 * арилгах → байршлын чанар ({@link QualityFilter}) → {@code telemetry.clean}. Түлхүүр unit_id тул
 * нэг төхөөрөмжийн бичлэг нэг partition-д (нэг store-д) дарааллаараа ирнэ. Store-ууд changelog-той
 * (RocksDB); exactly-once (Main).
 */
public final class DedupeTopology {

  public static final String SEEN_STORE = "dedupe-seen";
  public static final String QUALITY_STORE = "quality-last";

  private static final Logger LOG = LoggerFactory.getLogger(DedupeTopology.class);

  private DedupeTopology() {}

  /**
   * Topology үүсгэнэ.
   *
   * @param window давхардлыг хайх хугацаа (Kafka-д бичигдсэн цагаар): ACK алдагдаж дахин илгээх,
   *     хоёр DC-д ирэх хуулбар үүнд багтана. Үүнээс хожуу ирсэн хуулбарыг ClickHouse
   *     ReplacingMergeTree нэгтгэнэ.
   */
  public static Topology build(Duration window, QualityFilter.Config quality, Stats stats) {
    StreamsBuilder builder = new StreamsBuilder();
    builder.addStateStore(
        Stores.windowStoreBuilder(
            Stores.persistentWindowStore(SEEN_STORE, window.multipliedBy(2), window, false),
            Serdes.String(),
            Serdes.Long()));
    builder.addStateStore(
        Stores.keyValueStoreBuilder(
            Stores.persistentKeyValueStore(QUALITY_STORE), Serdes.String(), Serdes.ByteArray()));
    KStream<String, Parsed> parsed =
        builder.stream(Topics.TELEMETRY_DECODED, Consumed.with(Serdes.String(), Serdes.ByteArray()))
            .processValues(() -> new Parse(stats));
    // Задрахгүй мессеж → DLQ (эх байт, header-т шалтгаан). Нэг transaction-д (EOS) — алдагдахгүй.
    parsed
        .filter((key, value) -> value.telemetry() == null)
        .mapValues(Parsed::raw)
        .to(Topics.STREAM_DLQ, Produced.with(Serdes.String(), Serdes.ByteArray()));
    parsed
        .flatMapValues(Parsed::valid)
        .process(() -> new Dedupe(window, stats), SEEN_STORE)
        .process(() -> new Quality(new QualityFilter(quality), stats), QUALITY_STORE)
        .to(Topics.TELEMETRY_CLEAN, Produced.with(Serdes.String(), Serdes.ByteArray()));
    return builder.build();
  }

  /** Задарсан эсвэл задрахгүй (DLQ) мессеж; эх байтыг DLQ-д хадгалахын тулд хамт. */
  static final class Parsed {
    private final @Nullable TelemetryRecord telemetry;
    private final byte[] raw;

    Parsed(@Nullable TelemetryRecord telemetry, byte[] raw) {
      this.telemetry = telemetry;
      this.raw = raw;
    }

    @Nullable TelemetryRecord telemetry() {
      return telemetry;
    }

    byte[] raw() {
      return raw;
    }

    List<TelemetryRecord> valid() {
      TelemetryRecord t = telemetry;
      return t == null ? List.of() : List.of(t);
    }
  }

  /**
   * Protobuf задлах; задрахгүйг DLQ-ийн header-тай дамжуулна (partition-ийг зогсоохгүй, docs/12).
   */
  private static final class Parse implements FixedKeyProcessor<String, byte[], Parsed> {
    private final Stats stats;
    private @Nullable FixedKeyProcessorContext<String, Parsed> context;

    Parse(Stats stats) {
      this.stats = stats;
    }

    @Override
    public void init(FixedKeyProcessorContext<String, Parsed> context) {
      this.context = context;
    }

    @Override
    public void process(FixedKeyRecord<String, byte[]> record) {
      FixedKeyProcessorContext<String, Parsed> ctx = context;
      byte[] value = record.value();
      if (ctx == null || value == null) {
        return;
      }
      try {
        ctx.forward(record.withValue(new Parsed(TelemetryRecord.parseFrom(value), value)));
      } catch (InvalidProtocolBufferException e) {
        stats.invalid.increment();
        stats.dlq.increment();
        Optional<RecordMetadata> meta = ctx.recordMetadata();
        LOG.warn(
            "telemetry.decoded: protobuf задрахгүй (partition={} offset={}): {} — stream.dlq",
            meta.map(RecordMetadata::partition).orElse(-1),
            meta.map(RecordMetadata::offset).orElse(-1L),
            e.getMessage());
        Headers headers =
            Dlq.headers(
                Dlq.Stage.DEDUPE,
                Dlq.Reason.PROTOBUF,
                String.valueOf(e.getMessage()),
                meta.map(RecordMetadata::topic).orElse(""),
                meta.map(RecordMetadata::partition).orElse(-1),
                meta.map(RecordMetadata::offset).orElse(-1L),
                System.currentTimeMillis());
        // Эх header-ийг хадгална; өмнөх DLQ-ийн (replay хийсэн мессеж) dlq.* header-ийг хасна — эс
        // тэгвээс lastHeader хуучин шалтгааныг буцаана.
        for (Header h : record.headers()) {
          if (!h.key().startsWith(Dlq.PREFIX)) {
            headers.add(h);
          }
        }
        ctx.forward(record.withValue(new Parsed(null, value)).withHeaders(headers));
      }
    }
  }

  private static final class Dedupe
      implements Processor<String, TelemetryRecord, String, TelemetryRecord> {
    private final long windowMs;
    private final Stats stats;
    private @Nullable ProcessorContext<String, TelemetryRecord> context;
    private @Nullable WindowStore<String, Long> seen;

    Dedupe(Duration window, Stats stats) {
      this.windowMs = window.toMillis();
      this.stats = stats;
    }

    @Override
    public void init(ProcessorContext<String, TelemetryRecord> context) {
      this.context = context;
      this.seen = context.getStateStore(SEEN_STORE);
    }

    @Override
    public void process(Record<String, TelemetryRecord> record) {
      ProcessorContext<String, TelemetryRecord> ctx = context;
      WindowStore<String, Long> store = seen;
      TelemetryRecord telemetry = record.value();
      if (ctx == null || store == null || telemetry == null) {
        return;
      }
      String key = DedupeKey.of(telemetry);
      long now = record.timestamp();
      // Хоёр DC-ийн хуулбар өөр producer-ийн цагтай ирж болно — хоёр тийш нь хайна.
      try (WindowStoreIterator<Long> it = store.fetch(key, now - windowMs, now + windowMs)) {
        if (it.hasNext()) {
          stats.duplicates.increment();
          return;
        }
      }
      store.put(key, now, now);
      stats.forwarded.increment();
      ctx.forward(record.withValue(telemetry));
    }
  }

  private static final class Quality implements Processor<String, TelemetryRecord, String, byte[]> {
    private final QualityFilter filter;
    private final Stats stats;
    private @Nullable ProcessorContext<String, byte[]> context;
    private @Nullable KeyValueStore<String, byte[]> last;

    Quality(QualityFilter filter, Stats stats) {
      this.filter = filter;
      this.stats = stats;
    }

    @Override
    public void init(ProcessorContext<String, byte[]> context) {
      this.context = context;
      this.last = context.getStateStore(QUALITY_STORE);
    }

    @Override
    public void process(Record<String, TelemetryRecord> record) {
      ProcessorContext<String, byte[]> ctx = context;
      KeyValueStore<String, byte[]> store = last;
      TelemetryRecord telemetry = record.value();
      if (ctx == null || store == null || telemetry == null) {
        return;
      }
      String unit = telemetry.getUnitId();
      QualityFilter.Result result =
          filter.check(telemetry, QualityFilter.State.fromBytes(store.get(unit)));
      QualityFilter.State next = result.next();
      if (next != null) {
        store.put(unit, next.toBytes());
      }
      stats.quality(result.quality());
      stats.recordProcessLatency(
          System.currentTimeMillis()
              - mn.nomada.stream.Records.instant(telemetry.getServerTime()).toEpochMilli());
      ctx.forward(
          record.withValue(
              telemetry.toBuilder().setQuality(result.quality()).build().toByteArray()));
    }
  }
}
