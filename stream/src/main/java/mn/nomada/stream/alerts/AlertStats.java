package mn.nomada.stream.alerts;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import java.time.Duration;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/** Анхааруулгын тоолуур, хоцрол (Prometheus ба лог). */
public final class AlertStats {

  final Counter evaluated;

  /** Өмнө тооцсон цагаас хуучин бичлэг: төлөв өөрчлөхгүй (ADR-0019 §4). */
  final Counter old;

  final Counter started;
  final Counter late;
  final Counter ended;
  final Counter stored;
  final Counter rejected;
  final Counter popups;
  final Counter popupErrors;

  /** Олон машин зэрэг чимээгүй болсон тул хүлээлгэсэн «холболт тасарсан», partition бүрээр. */
  final Map<Object, Integer> held = new ConcurrentHashMap<>();

  /** Gateway хүлээн авснаас дүрэм шалгаж дуустал. */
  final Timer evaluateLatency;

  /** Gateway хүлээн авснаас цонхыг Centrifugo хүлээж автал (ADR-0019: p99 < 5 сек). */
  final Timer popupLatency;

  public AlertStats(MeterRegistry r) {
    evaluated = r.counter("stream_alerts_evaluated_total");
    old = r.counter("stream_alerts_skipped_old_total");
    started = r.counter("stream_alerts_started_total");
    late = r.counter("stream_alerts_late_total");
    ended = r.counter("stream_alerts_ended_total");
    stored = r.counter("stream_alerts_stored_total");
    rejected = r.counter("stream_alerts_rejected_total");
    popups = r.counter("stream_alerts_popups_total");
    popupErrors = r.counter("stream_alerts_popup_errors_total");
    Gauge.builder("stream_alerts_offline_held", held, AlertStats::sum).register(r);
    evaluateLatency = timer(r, "stream_alerts_evaluate_latency_seconds");
    popupLatency = timer(r, "stream_alerts_popup_latency_seconds");
  }

  private static double sum(Map<Object, Integer> m) {
    return m.values().stream().mapToInt(Integer::intValue).sum();
  }

  private static Timer timer(MeterRegistry r, String name) {
    return Timer.builder(name)
        .serviceLevelObjectives(
            Duration.ofMillis(500),
            Duration.ofSeconds(1),
            Duration.ofSeconds(2),
            Duration.ofSeconds(5),
            Duration.ofSeconds(30))
        .register(r);
  }

  static void record(Timer t, long ms) {
    // Цагийн зөрүүгээр сөрөг гарвал 0.
    t.record(Duration.ofMillis(Math.max(0, ms)));
  }

  public String line() {
    return String.format(
        Locale.ROOT,
        "шалгасан=%.0f хуучин=%.0f эхэлсэн=%.0f (хоцорсон=%.0f) дууссан=%.0f хадгалсан=%.0f"
            + " татгалзсан=%.0f цонх=%.0f цонхны_алдаа=%.0f",
        evaluated.count(),
        old.count(),
        started.count(),
        late.count(),
        ended.count(),
        stored.count(),
        rejected.count(),
        popups.count(),
        popupErrors.count());
  }
}
