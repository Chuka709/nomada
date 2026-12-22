package mn.nomada.stream.alerts;

import com.google.protobuf.InvalidProtocolBufferException;
import java.util.List;
import java.util.Locale;
import mn.nomada.schemas.alert.v1.AlertEvent;
import mn.nomada.schemas.telemetry.v1.Position;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.Records;
import mn.nomada.stream.Topics;
import org.apache.kafka.common.serialization.Serdes;
import org.apache.kafka.streams.StreamsBuilder;
import org.apache.kafka.streams.Topology;
import org.apache.kafka.streams.kstream.Consumed;
import org.apache.kafka.streams.kstream.Produced;
import org.apache.kafka.streams.processor.api.Processor;
import org.apache.kafka.streams.processor.api.ProcessorContext;
import org.apache.kafka.streams.processor.api.Record;
import org.apache.kafka.streams.state.KeyValueStore;
import org.apache.kafka.streams.state.Stores;
import org.jspecify.annotations.Nullable;

/**
 * {@code telemetry.clean} → дүрэм шалгах → {@code alert.events} (ADR-0019 §1). Түлхүүр unit_id: нэг
 * машины бичлэг дарааллаараа нэг store-д. Зөвхөн чанар OK байршил — түүхээр турших ч мөн адил.
 */
public final class AlertTopology {

  static final String STATE_STORE = "alert-state";

  private AlertTopology() {}

  public static Topology build(RuleBook book, AlertStats stats) {
    StreamsBuilder builder = new StreamsBuilder();
    builder.addStateStore(
        Stores.keyValueStoreBuilder(
            Stores.persistentKeyValueStore(STATE_STORE), Serdes.String(), Serdes.ByteArray()));
    builder.stream(Topics.TELEMETRY_CLEAN, Consumed.with(Serdes.String(), Serdes.ByteArray()))
        .process(() -> new Evaluate(book, stats), STATE_STORE)
        .to(Topics.ALERT_EVENTS, Produced.with(Serdes.String(), Serdes.ByteArray()));
    return builder.build();
  }

  private static final class Evaluate implements Processor<String, byte[], String, byte[]> {
    private final RuleBook book;
    private final AlertStats stats;
    private @Nullable ProcessorContext<String, byte[]> context;
    private @Nullable KeyValueStore<String, byte[]> store;

    Evaluate(RuleBook book, AlertStats stats) {
      this.book = book;
      this.stats = stats;
    }

    @Override
    public void init(ProcessorContext<String, byte[]> context) {
      this.context = context;
      this.store = context.getStateStore(STATE_STORE);
    }

    @Override
    public void process(Record<String, byte[]> record) {
      ProcessorContext<String, byte[]> ctx = context;
      KeyValueStore<String, byte[]> states = store;
      byte[] value = record.value();
      if (ctx == null || states == null || value == null) {
        return;
      }
      TelemetryRecord t;
      try {
        t = TelemetryRecord.parseFrom(value);
      } catch (InvalidProtocolBufferException e) {
        return; // ClickHouse sink ижил мессежийг DLQ-д бичдэг
      }
      if (t.getQuality() != PositionQuality.POSITION_QUALITY_OK || !t.hasPosition()) {
        return;
      }
      String tenant = t.getTenantId().toLowerCase(Locale.ROOT);
      String unit = t.getUnitId().toLowerCase(Locale.ROOT);
      List<Rule> rules = book.rulesFor(tenant, unit);
      byte[] before = states.get(unit);
      if (rules.isEmpty() && before == null) {
        return;
      }
      UnitState state = UnitState.fromBytes(before);
      boolean noIgnition = book.ignitionDisabled(tenant, unit);
      if (noIgnition) {
        state.ignition = null;
      }
      Position p = t.getPosition();
      long serverT = Records.instant(t.getServerTime()).toEpochMilli();
      Evaluator.Point point =
          new Evaluator.Point(
              Records.effectiveTime(t).toEpochMilli(),
              serverT,
              p.getLatitude(),
              p.getLongitude(),
              p.hasSpeedKmh() ? p.getSpeedKmh() : null,
              (t.hasIgnition() && !noIgnition) ? t.getIgnition() : null);
      boolean applied =
          Evaluator.step(
              state,
              tenant,
              unit,
              point,
              rules,
              event -> {
                count(event);
                ctx.forward(record.withKey(unit).withValue(event.toByteArray()));
              });
      if (!applied) {
        stats.old.increment();
        return;
      }
      // Дүрэмгүй болсон машины төлөвийг хадгалахгүй.
      states.put(unit, state.rules.isEmpty() && rules.isEmpty() ? null : state.toBytes());
      stats.evaluated.increment();
      AlertStats.record(stats.evaluateLatency, System.currentTimeMillis() - serverT);
    }

    private void count(AlertEvent event) {
      if (event.hasEndedAt()) {
        stats.ended.increment();
        return;
      }
      stats.started.increment();
      if (event.getLate()) {
        stats.late.increment();
      }
    }
  }
}
