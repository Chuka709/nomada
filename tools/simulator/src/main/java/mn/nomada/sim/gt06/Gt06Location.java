package mn.nomada.sim.gt06;

import java.time.Instant;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import mn.nomada.sim.proto.Fix;

/**
 * GT06 0x12 байршил — талбаруудыг пакетын хэлбэрээр нь (raw) хадгална.
 *
 * @param year 2000 оноос хойш
 * @param gpsInfo дээд 4 бит: GPS мэдээллийн урт, доод 4 бит: хиймэл дагуул
 * @param latitude минут × 30000 (тэмдэггүй; бөмбөрцгийн тал {@code courseStatus}-д)
 * @param courseStatus bit12 байршил тогтсон, bit11 баруун, bit10 хойд, bit0–9 чиглэл
 * @param cellId 3 байт
 */
public record Gt06Location(
    int year,
    int month,
    int day,
    int hour,
    int minute,
    int second,
    int gpsInfo,
    long latitude,
    long longitude,
    int speed,
    int courseStatus,
    int mcc,
    int mnc,
    int lac,
    int cellId,
    int serial) {

  static final int POSITIONED = 0x1000;
  static final int WEST = 0x0800;
  static final int NORTH = 0x0400;

  /** Монгол: MCC 428. */
  static final int MCC_MONGOLIA = 428;

  public static Gt06Location of(Fix f, int mnc, int lac, int cellId, int serial) {
    ZonedDateTime t = Instant.ofEpochMilli(f.timeMs()).atZone(ZoneOffset.UTC);
    int course = Math.floorMod(f.heading(), 360);
    int status =
        POSITIONED | (f.lat() >= 0 ? NORTH : 0) | (f.lon() < 0 ? WEST : 0) | (course & 0x3FF);
    return new Gt06Location(
        t.getYear() - 2000,
        t.getMonthValue(),
        t.getDayOfMonth(),
        t.getHour(),
        t.getMinute(),
        t.getSecond(),
        0xC0 | Math.min(f.satellites(), 15),
        Math.round(Math.abs(f.lat()) * 60 * 30_000),
        Math.round(Math.abs(f.lon()) * 60 * 30_000),
        Math.min(f.speedKmh(), 255),
        status,
        MCC_MONGOLIA,
        mnc,
        lac,
        cellId,
        serial);
  }

  public double latitudeDegrees() {
    double v = latitude / 30_000.0 / 60;
    return (courseStatus & NORTH) != 0 ? v : -v;
  }

  public double longitudeDegrees() {
    double v = longitude / 30_000.0 / 60;
    return (courseStatus & WEST) != 0 ? -v : v;
  }

  public int course() {
    return courseStatus & 0x3FF;
  }
}
