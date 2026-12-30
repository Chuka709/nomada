package mn.nomada.stream.alerts;

import com.google.protobuf.InvalidProtocolBufferException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.function.Consumer;
import java.util.function.LongSupplier;
import mn.nomada.schemas.alert.v1.AlertEvent;
import mn.nomada.schemas.telemetry.v1.Position;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.Records;
import mn.nomada.stream.Topics;
import mn.nomada.stream.quality.QualityFilter;
import org.apache.kafka.common.serialization.Serdes;
import org.apache.kafka.streams.KeyValue;
import org.apache.kafka.streams.StreamsBuilder;
import org.apache.kafka.streams.Topology;
import org.apache.kafka.streams.kstream.Consumed;
import org.apache.kafka.streams.kstream.Produced;
import org.apache.kafka.streams.processor.PunctuationType;
import org.apache.kafka.streams.processor.api.Processor;
import org.apache.kafka.streams.processor.api.ProcessorContext;
import org.apache.kafka.streams.processor.api.Record;
import org.apache.kafka.streams.state.KeyValueIterator;
import org.apache.kafka.streams.state.KeyValueStore;
import org.apache.kafka.streams.state.Stores;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * {@code telemetry.clean} → дүрэм шалгах → {@code alert.events} (ADR-0019 §1). Түлхүүр unit_id: нэг
 * машины бичлэг дарааллаараа нэг store-д. Зөвхөн чанар OK байршил — түүхээр турших ч мөн адил.
 */
public final class AlertTopology {

  private static final Logger LOG = LoggerFactory.getLogger(AlertTopology.class);
  static final String STATE_STORE = "alert-state";

  private AlertTopology() {}

  /** Таймераар шалгах давтамж: «холболт тасарсан» үүнээс илүү хоцрохгүй. */
  static final Duration SWEEP = Duration.ofSeconds(30);

  /** Үүнээс цөөн бичлэг хоцорсон бол гүйцсэнд тооцно (transaction marker-ууд орно). */
  private static final long CAUGHT_UP_RECORDS = 500;

  private static final long CAUGHT_UP_MS = 60_000;

  /**
   * Урсгалын бүтэц.
   *
   * @param lag энэ group-ийн хоцрол, бичлэгээр; сөрөг — мэдэгдэхгүй. Хоцорсон үед «мэдээлэл ирэхгүй
   *     байна» гэж дүгнэхгүй: ирсэн ч уншаагүй байж болно.
   */
  public static Topology build(RuleBook book, AlertStats stats, LongSupplier lag) {
    OutageGuard guard = new OutageGuard();
    StreamsBuilder builder = new StreamsBuilder();
    builder.addStateStore(
        Stores.keyValueStoreBuilder(
            Stores.persistentKeyValueStore(STATE_STORE), Serdes.String(), Serdes.ByteArray()));
    builder.stream(Topics.TELEMETRY_CLEAN, Consumed.with(Serdes.String(), Serdes.ByteArray()))
        .process(() -> new Evaluate(book, stats, guard, lag), STATE_STORE)
        .to(Topics.ALERT_EVENTS, Produced.with(Serdes.String(), Serdes.ByteArray()));
    return builder.build();
  }

  private static final class Evaluate implements Processor<String, byte[], String, byte[]> {
    private final RuleBook book;
    private final AlertStats stats;
    private final OutageGuard guard;
    private final LongSupplier lag;
    private long processedAt = Long.MIN_VALUE;
    private long processedDelay;

    /** Бусад partition-той хамт дор хаяж нэг тойрог мэдээлсэн: түүнээс өмнө дүгнэхгүй. */
    private boolean reported;

    private @Nullable ProcessorContext<String, byte[]> context;
    private @Nullable KeyValueStore<String, byte[]> store;

    Evaluate(RuleBook book, AlertStats stats, OutageGuard guard, LongSupplier lag) {
      this.book = book;
      this.stats = stats;
      this.guard = guard;
      this.lag = lag;
    }

    @Override
    public void init(ProcessorContext<String, byte[]> context) {
      this.context = context;
      this.store = context.getStateStore(STATE_STORE);
      var unused = context.schedule(SWEEP, PunctuationType.WALL_CLOCK_TIME, this::sweep);
    }

    @Override
    public void close() {
      ProcessorContext<String, byte[]> ctx = context;
      if (ctx != null) {
        guard.remove(ctx.taskId());
        stats.held.remove(ctx.taskId());
      }
    }

    private boolean caughtUp(long now) {
      long behind = lag.getAsLong();
      return behind >= 0
          && (behind <= CAUGHT_UP_RECORDS
              || (now - processedAt < SWEEP.toMillis() && processedDelay < CAUGHT_UP_MS));
    }

    private record Silent(String unit, UnitState state, List<Rule> rules) {}

    private void sweep(long now) {
      ProcessorContext<String, byte[]> ctx = context;
      KeyValueStore<String, byte[]> states = store;
      if (ctx == null || states == null) {
        return;
      }
      if (!book.hasOffline() || !caughtUp(now)) {
        reported = false;
        return;
      }
      List<Silent> candidates = new ArrayList<>();
      List<Long> silent = new ArrayList<>();
      int active = 0;
      try (KeyValueIterator<String, byte[]> all = states.all()) {
        while (all.hasNext()) {
          KeyValue<String, byte[]> e = all.next();
          UnitState s = UnitState.fromBytes(e.value);
          if (s.lastSeen == Long.MIN_VALUE) {
            continue; // шинэ хувилбараас хойш мэдээ ирээгүй
          }
          List<Rule> rules =
              book.rulesFor(s.tenant, e.key).stream().filter(r -> r.offline != null).toList();
          boolean quiet = now - s.lastSeen >= OutageGuard.SILENT_MS;
          if (Evaluator.wasMoving(s)) {
            if (!quiet) {
              active++;
            } else if (!Evaluator.announced(s, rules)) {
              silent.add(s.lastSeen);
            }
          }
          if (quiet && !rules.isEmpty()) {
            candidates.add(new Silent(e.key, s, rules));
          }
        }
      }
      guard.report(ctx.taskId(), new OutageGuard.Part(active, silent.stream().sorted().toList()));
      if (!reported) {
        // Дөнгөж ассан эсвэл гүйцсэн: бусад partition хараахан мэдээлээгүй тул олноороо тасарсан
        // эсэхийг мэдэхгүй.
        reported = true;
        return;
      }
      int[] held = {0};
      for (Silent c : candidates) {
        boolean changed =
            Evaluator.silent(
                c.state(),
                c.unit(),
                now,
                c.rules(),
                lastSeen -> {
                  boolean hold = now - lastSeen < OutageGuard.MAX_HOLD_MS && guard.outage(lastSeen);
                  held[0] += hold ? 1 : 0;
                  return hold;
                },
                event -> {
                  count(event);
                  ctx.forward(new Record<>(c.unit(), event.toByteArray(), now));
                });
        if (changed) {
          states.put(c.unit(), c.state().toBytes());
        }
      }
      stats.held.put(ctx.taskId(), held[0]);
      if (held[0] > 0) {
        LOG.error(
            "{}: {} машин зэрэг чимээгүй болсон — манай талын гэмтэл байж болзошгүй, «холболт"
                + " тасарсан» анхааруулгыг хүлээлгэв",
            ctx.taskId(),
            held[0]);
      }
    }

    @Override
    public void process(Record<String, byte[]> record) {
      ProcessorContext<String, byte[]> ctx = context;
      KeyValueStore<String, byte[]> states = store;
      byte[] value = record.value();
      if (ctx == null || states == null || value == null) {
        return;
      }
      TelemetryRecord t = parse(value);
      if (t == null) {
        return; // ClickHouse sink ижил мессежийг DLQ-д бичдэг
      }
      boolean fix = t.getQuality() == PositionQuality.POSITION_QUALITY_OK && t.hasPosition();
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
      long serverT = Records.instant(t.getServerTime()).toEpochMilli();
      processedAt = ctx.currentSystemTimeMs();
      processedDelay = processedAt - serverT;
      state.tenant = tenant;
      Consumer<AlertEvent> emit =
          event -> {
            count(event);
            ctx.forward(record.withKey(unit).withValue(event.toByteArray()));
          };
      Evaluator.connected(state, serverT, rules, emit);
      long deviceT = Records.effectiveTime(t).toEpochMilli();
      Signals signals = Signals.of(t.getParamsMap());
      Boolean ignition = (t.hasIgnition() && !noIgnition) ? t.getIgnition() : null;
      Evaluator.Sensors sensors =
          new Evaluator.Sensors() {
            @Override
            public Sensor.@Nullable Reading read(String name) {
              Sensor sensor = book.sensor(tenant, unit, name);
              // Мэдрэгчгүй (устгасан) машинд утга байхгүй: үргэлжилж буй анхааруулга дуусна.
              return sensor == null
                  ? Sensor.Reading.NONE
                  : sensor.read(t.getParamsMap(), deviceT, ignition);
            }

            @Override
            public Sensor.Label label(String name) {
              return book.label(tenant, unit, name);
            }
          };
      if (!fix) {
        var unused =
            Evaluator.signal(
                state,
                tenant,
                unit,
                deviceT,
                serverT,
                ignition,
                QualityFilter.lostFix(t),
                signals,
                sensors,
                rules,
                emit);
        states.put(unit, state.rules.isEmpty() && rules.isEmpty() ? null : state.toBytes());
        return;
      }
      Position p = t.getPosition();
      Evaluator.Point point =
          new Evaluator.Point(
              deviceT,
              serverT,
              p.getLatitude(),
              p.getLongitude(),
              p.hasSpeedKmh() ? p.getSpeedKmh() : null,
              ignition,
              signals,
              sensors);
      boolean applied = Evaluator.step(state, tenant, unit, point, rules, emit);
      // Дүрэмгүй болсон машины төлөвийг хадгалахгүй. Хуучин бичлэг ч холболтын цагийг шинэчилнэ.
      states.put(unit, state.rules.isEmpty() && rules.isEmpty() ? null : state.toBytes());
      if (!applied) {
        stats.old.increment();
        return;
      }
      stats.evaluated.increment();
      AlertStats.record(stats.evaluateLatency, System.currentTimeMillis() - serverT);
    }

    private static @Nullable TelemetryRecord parse(byte[] value) {
      try {
        return TelemetryRecord.parseFrom(value);
      } catch (InvalidProtocolBufferException e) {
        return null;
      }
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
