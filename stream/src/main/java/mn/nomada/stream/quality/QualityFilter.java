package mn.nomada.stream.quality;

import java.nio.ByteBuffer;
import java.time.Duration;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.stream.Records;
import org.jspecify.annotations.Nullable;

/**
 * Байршлын чанарын шүүлтүүр (docs/12 «GPS-ийн чанар»). H02, GPS103 зэрэг checksum-гүй протоколд
 * эвдэрсэн пакет decode болж «хүчинтэй» координат гаргаж болдог тул энд шалгана.
 *
 * <ol>
 *   <li>Байршилгүй → {@code NO_POSITION}; fix хүчингүй → {@code NO_FIX}.
 *   <li>Координат хүрээнээс гадуур, NaN эсвэл 0/0 → {@code OUT_OF_RANGE}.
 *   <li>Мэдээлсэн хурд &gt; {@code maxReportedSpeedKmh} → {@code SPEED}.
 *   <li>Сүүлд хүлээн авсан цэгээс {@code minJumpM}-ээс хол, {@code maxSpeedKmh}-ээс хурдан → {@code
 *       JUMP}. Машин үнэхээр шилжсэн (жишээ нь эхний цэг өөрөө буруу байсан) бол шинэ байрлалд бие
 *       биетэйгээ нийцсэн {@code confirmPoints} цэг дараалан ирэхэд хүлээн авч, лавлах цэгийг
 *       шилжүүлнэ. Лавлах цэг {@code staleAfter}-аас хуучин бол шалгахгүй.
 * </ol>
 *
 * Хоцорсон (лавлахаас хуучин) цэгийг ч цагийн зөрүүгээр нь шалгана, гэхдээ лавлах цэгийг
 * өөрчлөхгүй.
 */
public final class QualityFilter {

  /** Тохиргоо. */
  public record Config(
      double maxSpeedKmh,
      double maxReportedSpeedKmh,
      double minJumpM,
      Duration staleAfter,
      int confirmPoints) {
    public static Config defaults() {
      return new Config(300, 400, 500, Duration.ofHours(1), 2);
    }
  }

  /** Нэг unit-ийн төлөв (state store-д 60 байт). */
  public record State(
      double lat,
      double lon,
      long timeMs,
      double candLat,
      double candLon,
      long candTimeMs,
      int candCount) {

    static final int BYTES = 8 * 6 + 4;

    static State at(double lat, double lon, long timeMs) {
      return new State(lat, lon, timeMs, 0, 0, 0, 0);
    }

    public byte[] toBytes() {
      return ByteBuffer.allocate(BYTES)
          .putDouble(lat)
          .putDouble(lon)
          .putLong(timeMs)
          .putDouble(candLat)
          .putDouble(candLon)
          .putLong(candTimeMs)
          .putInt(candCount)
          .array();
    }

    public static @Nullable State fromBytes(byte @Nullable [] bytes) {
      if (bytes == null || bytes.length != BYTES) {
        return null;
      }
      ByteBuffer b = ByteBuffer.wrap(bytes);
      return new State(
          b.getDouble(),
          b.getDouble(),
          b.getLong(),
          b.getDouble(),
          b.getDouble(),
          b.getLong(),
          b.getInt());
    }
  }

  /** Шалгалтын үр дүн ба шинэ төлөв (null = өөрчлөхгүй). */
  public record Result(PositionQuality quality, @Nullable State next) {}

  private static final double EARTH_RADIUS_M = 6_371_008.8;
  private static final double EPSILON_DEG = 1e-6;

  private final Config config;

  public QualityFilter(Config config) {
    this.config = config;
  }

  /**
   * GPS дохиогүй бичлэг: fix хүчингүй эсвэл байршил нь 0/0. Байршил огт агуулаагүй мессеж
   * (heartbeat) GPS-ийн тухай юу ч хэлэхгүй тул хамаарахгүй.
   */
  public static boolean lostFix(TelemetryRecord r) {
    return r.getQuality() == PositionQuality.POSITION_QUALITY_NO_FIX
        || r.getQuality() == PositionQuality.POSITION_QUALITY_OUT_OF_RANGE;
  }

  public Result check(TelemetryRecord record, @Nullable State last) {
    if (!record.hasPosition()) {
      return new Result(PositionQuality.POSITION_QUALITY_NO_POSITION, null);
    }
    var position = record.getPosition();
    double lat = position.getLatitude();
    double lon = position.getLongitude();
    if (!Double.isFinite(lat)
        || !Double.isFinite(lon)
        || Math.abs(lat) > 90
        || Math.abs(lon) > 180
        || (Math.abs(lat) < EPSILON_DEG && Math.abs(lon) < EPSILON_DEG)) {
      return new Result(PositionQuality.POSITION_QUALITY_OUT_OF_RANGE, null);
    }
    if (!position.getValid()) {
      return new Result(PositionQuality.POSITION_QUALITY_NO_FIX, null);
    }
    if (position.hasSpeedKmh()
        && !(position.getSpeedKmh() >= 0
            && position.getSpeedKmh() <= config.maxReportedSpeedKmh())) {
      return new Result(PositionQuality.POSITION_QUALITY_SPEED, null);
    }
    long time = Records.effectiveTime(record).toEpochMilli();
    if (last == null) {
      return ok(State.at(lat, lon, time));
    }
    boolean newer = time >= last.timeMs();
    if (Math.abs(time - last.timeMs()) > config.staleAfter().toMillis()) {
      return newer ? ok(State.at(lat, lon, time)) : ok(null);
    }
    if (!isJump(last.lat(), last.lon(), last.timeMs(), lat, lon, time)) {
      return newer ? ok(State.at(lat, lon, time)) : ok(null);
    }
    if (!newer) {
      // Хоцорсон цэг лавлахаас үсэрсэн — нэр дэвшигчид оруулахгүй.
      return new Result(PositionQuality.POSITION_QUALITY_JUMP, null);
    }
    // Лавлахаас үсэрсэн: өмнөх нэр дэвшигчтэй нийцвэл тоолно, хангалттай бол шинэ байрлалыг хүлээн
    // авна.
    boolean consistent =
        last.candCount() > 0
            && time >= last.candTimeMs()
            && !isJump(last.candLat(), last.candLon(), last.candTimeMs(), lat, lon, time);
    int count = consistent ? last.candCount() + 1 : 1;
    if (count >= config.confirmPoints()) {
      return ok(State.at(lat, lon, time));
    }
    return new Result(
        PositionQuality.POSITION_QUALITY_JUMP,
        new State(last.lat(), last.lon(), last.timeMs(), lat, lon, time, count));
  }

  private static Result ok(@Nullable State next) {
    return new Result(PositionQuality.POSITION_QUALITY_OK, next);
  }

  private boolean isJump(double lat1, double lon1, long t1, double lat2, double lon2, long t2) {
    double meters = distanceM(lat1, lon1, lat2, lon2);
    if (meters <= config.minJumpM()) {
      return false;
    }
    double seconds = Math.max(Math.abs(t2 - t1) / 1000.0, 1.0);
    return meters / seconds * 3.6 > config.maxSpeedKmh();
  }

  /** Haversine, метр. */
  public static double distanceM(double lat1, double lon1, double lat2, double lon2) {
    double p1 = Math.toRadians(lat1);
    double p2 = Math.toRadians(lat2);
    double dp = p2 - p1;
    double dl = Math.toRadians(lon2 - lon1);
    double a =
        Math.sin(dp / 2) * Math.sin(dp / 2)
            + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
  }
}
