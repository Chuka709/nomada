package mn.nomada.stream.routes;

import com.google.protobuf.InvalidProtocolBufferException;
import com.google.protobuf.Timestamp;
import java.util.List;
import java.util.Locale;
import mn.nomada.schemas.route.v1.RouteEvent;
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
 * {@code telemetry.clean} → цэгт ирсэн, явсан → {@code route.events}. Түлхүүр unit_id; зөвхөн чанар
 * OK байршил. Явж буй маршрутгүй машинд төлөв хадгалахгүй.
 */
public final class RouteTopology {

  static final String STATE_STORE = "route-progress";

  private RouteTopology() {}

  public static Topology build(RouteBook book, RouteStats stats) {
    StreamsBuilder builder = new StreamsBuilder();
    builder.addStateStore(
        Stores.keyValueStoreBuilder(
            Stores.persistentKeyValueStore(STATE_STORE), Serdes.String(), Serdes.ByteArray()));
    builder.stream(Topics.TELEMETRY_CLEAN, Consumed.with(Serdes.String(), Serdes.ByteArray()))
        .process(() -> new Track(book, stats), STATE_STORE)
        .to(Topics.ROUTE_EVENTS, Produced.with(Serdes.String(), Serdes.ByteArray()));
    return builder.build();
  }

  private static Timestamp timestamp(long ms) {
    return Timestamp.newBuilder()
        .setSeconds(Math.floorDiv(ms, 1000L))
        .setNanos(Math.floorMod(ms, 1000) * 1_000_000)
        .build();
  }

  private static final class Track implements Processor<String, byte[], String, byte[]> {
    private final RouteBook book;
    private final RouteStats stats;
    private @Nullable ProcessorContext<String, byte[]> context;
    private @Nullable KeyValueStore<String, byte[]> store;

    Track(RouteBook book, RouteStats stats) {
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
      String unit = t.getUnitId().toLowerCase(Locale.ROOT);
      List<RouteBook.Route> routes = book.routesFor(t.getTenantId().toLowerCase(Locale.ROOT), unit);
      byte[] before = states.get(unit);
      if (routes.isEmpty()) {
        if (before != null) {
          states.delete(unit);
        }
        return;
      }
      if (t.getQuality() != PositionQuality.POSITION_QUALITY_OK || !t.hasPosition()) {
        return;
      }
      UnitProgress state = UnitProgress.fromBytes(before);
      state.retain(routes);
      Position p = t.getPosition();
      StopTracker.Fix fix =
          new StopTracker.Fix(
              Records.effectiveTime(t).toEpochMilli(),
              p.getLatitude(),
              p.getLongitude(),
              p.hasSpeedKmh() ? p.getSpeedKmh() : null);
      boolean applied =
          StopTracker.step(
              state,
              fix,
              routes,
              (route, stop, arrived, at) -> {
                (arrived ? stats.arrived : stats.departed).increment();
                RouteEvent event =
                    RouteEvent.newBuilder()
                        .setTenantId(route.tenant())
                        .setRouteId(route.id().toString())
                        .setStopId(stop.toString())
                        .setUnitId(unit)
                        .setType(
                            arrived ? RouteEvent.Type.TYPE_ARRIVED : RouteEvent.Type.TYPE_DEPARTED)
                        .setOccurredAt(timestamp(at))
                        .setServerTime(t.getServerTime())
                        .build();
                ctx.forward(record.withKey(unit).withValue(event.toByteArray()));
              });
      if (!applied) {
        stats.old.increment();
        return;
      }
      states.put(unit, state.toBytes());
      stats.evaluated.increment();
    }
  }
}
