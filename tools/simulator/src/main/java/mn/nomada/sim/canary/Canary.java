package mn.nomada.sim.canary;

import java.io.IOException;
import java.time.Clock;
import java.time.Duration;
import java.util.UUID;
import mn.nomada.sim.canary.CanaryMetrics.Result;
import mn.nomada.sim.proto.Fix;
import org.jspecify.annotations.Nullable;

/**
 * Нэг канар шалгалт (docs/11 «Синтетик шалгалт»): бичлэг илгээнэ → ACK (Kafka {@code acks=all}) →
 * нийтийн API-д тэр бичлэг харагдана. Бичлэгийг төхөөрөмжийн цаг (секунд) ба шалгалт бүрт өөр
 * байршлаар таньдаг тул ижил машинд өөр төхөөрөмж бичсэн ч буруу «амжилт» гарахгүй.
 */
public final class Canary {
  /** Машины төлөвийн эх сурвалж ({@link StateApi}; тестэд хуурамч). */
  @FunctionalInterface
  public interface StateSource {
    StateApi.@Nullable State state(UUID unitId) throws IOException, InterruptedException;
  }

  /** Байршил таарсан гэж үзэх зөрүү (протоколын нарийвчлал: NMEA-ийн минут ≈ 2·10⁻⁶°). */
  static final double TOLERANCE_DEG = 5e-5;

  /** Шалгалт бүрийн байршлын алхам (≈ 11 м); 100 шалгалтын дараа давтагдана. */
  static final double STEP_DEG = 1e-4;

  private final CanaryDevice device;
  private final StateSource states;
  private final UUID unitId;
  private final double baseLat;
  private final double baseLon;
  private final Duration visibleTimeout;
  private final Duration pollEvery;
  private final Clock clock;
  private @Nullable String lastError;

  public Canary(
      CanaryDevice device,
      StateSource states,
      UUID unitId,
      double baseLat,
      double baseLon,
      Duration visibleTimeout,
      Duration pollEvery,
      Clock clock) {
    this.device = device;
    this.states = states;
    this.unitId = unitId;
    this.baseLat = baseLat;
    this.baseLon = baseLon;
    this.visibleTimeout = visibleTimeout;
    this.pollEvery = pollEvery;
    this.clock = clock;
  }

  /** Сүүлийн алдаатай шалгалтын шалтгаан (лог). */
  public @Nullable String lastError() {
    return lastError;
  }

  /** {@code seq}-р шалгалтыг ажиллуулж үр дүнг {@code metrics}-д бичнэ. */
  public Result check(long seq, CanaryMetrics metrics) throws InterruptedException {
    lastError = null;
    long epochSec = clock.instant().getEpochSecond();
    double lat = baseLat + (seq % 100) * STEP_DEG;
    double lon = baseLon + (seq % 100) * STEP_DEG;
    Fix fix = new Fix(epochSec * 1000, lat, lon, 1350, 0, 0, 10, false, 12_500, 0, 25);

    long start = System.nanoTime();
    try {
      device.send(fix);
    } catch (CanaryDevice.AckTimeoutException e) {
      return done(metrics, Result.ACK_TIMEOUT, Double.NaN, Double.NaN, e);
    } catch (IOException | RuntimeException e) {
      return done(metrics, Result.GATEWAY_ERROR, Double.NaN, Double.NaN, e);
    }
    double ackSec = seconds(System.nanoTime() - start);

    long deadline = start + visibleTimeout.toNanos();
    @Nullable Exception apiError = null;
    while (true) {
      try {
        StateApi.State s = states.state(unitId);
        apiError = null;
        if (s != null
            && s.deviceTime().getEpochSecond() == epochSec
            && Math.abs(s.lat() - lat) < TOLERANCE_DEG
            && Math.abs(s.lon() - lon) < TOLERANCE_DEG) {
          return done(metrics, Result.OK, ackSec, seconds(System.nanoTime() - start), null);
        }
      } catch (IOException | RuntimeException e) {
        apiError = e;
      }
      long left = deadline - System.nanoTime();
      if (left <= 0) {
        break;
      }
      Thread.sleep(Math.max(1, Math.min(pollEvery.toMillis(), left / 1_000_000L)));
    }
    return apiError != null
        ? done(metrics, Result.API_ERROR, ackSec, Double.NaN, apiError)
        : done(
            metrics,
            Result.NOT_VISIBLE,
            ackSec,
            Double.NaN,
            new IOException(visibleTimeout + "-д API-д харагдсангүй"));
  }

  private Result done(
      CanaryMetrics metrics, Result r, double ackSec, double e2eSec, @Nullable Exception error) {
    lastError = error == null ? null : error.getMessage();
    metrics.record(r, ackSec, e2eSec, clock.millis() / 1000.0);
    return r;
  }

  private static double seconds(long nanos) {
    return nanos / 1e9;
  }
}
