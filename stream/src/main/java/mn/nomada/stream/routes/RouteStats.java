package mn.nomada.stream.routes;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import java.time.Duration;
import java.util.Locale;

/** Маршрутын явцын тоолуур, хоцрол (Prometheus ба лог). */
public final class RouteStats {

  /** Явж буй маршруттай машины бичлэг. */
  final Counter evaluated;

  final Counter old;
  final Counter arrived;
  final Counter departed;
  final Counter stored;

  /** Давтагдсан, хүн тэмдэглэсэн, цэг нь хасагдсан. */
  final Counter stale;

  final Counter rejected;

  /** Өдөөсөн бичлэгийг gateway хүлээн авснаас санд бичигдэх хүртэл. */
  final Timer latency;

  public RouteStats(MeterRegistry r) {
    evaluated = r.counter("stream_routes_evaluated_total");
    old = r.counter("stream_routes_skipped_old_total");
    arrived = r.counter("stream_routes_arrived_total");
    departed = r.counter("stream_routes_departed_total");
    stored = r.counter("stream_routes_stored_total");
    stale = r.counter("stream_routes_stale_total");
    rejected = r.counter("stream_routes_rejected_total");
    latency =
        Timer.builder("stream_routes_latency_seconds")
            .serviceLevelObjectives(
                Duration.ofMillis(500),
                Duration.ofSeconds(1),
                Duration.ofSeconds(2),
                Duration.ofSeconds(5),
                Duration.ofSeconds(30))
            .register(r);
  }

  public String line() {
    return String.format(
        Locale.ROOT,
        "шалгасан=%.0f хуучин=%.0f ирсэн=%.0f явсан=%.0f хадгалсан=%.0f давтагдсан=%.0f"
            + " татгалзсан=%.0f",
        evaluated.count(),
        old.count(),
        arrived.count(),
        departed.count(),
        stored.count(),
        stale.count(),
        rejected.count());
  }
}
