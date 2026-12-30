package mn.nomada.stream.quality;

import static mn.nomada.stream.TestRecords.at;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;

import mn.nomada.schemas.telemetry.v1.DeviceTimeStatus;
import mn.nomada.schemas.telemetry.v1.PositionQuality;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;

class QualityFilterTest {

  private final QualityFilter filter = new QualityFilter(QualityFilter.Config.defaults());
  private QualityFilter.@Nullable State state;

  private PositionQuality feed(TelemetryRecord record) {
    QualityFilter.Result result = filter.check(record, state);
    if (result.next() != null) {
      state = QualityFilter.State.fromBytes(result.next().toBytes());
    }
    return result.quality();
  }

  @Test
  void normalTrackIsOk() {
    // ~11 м/с = 40 км/ц
    for (int i = 0; i < 10; i++) {
      assertEquals(
          PositionQuality.POSITION_QUALITY_OK,
          feed(at(i * 10L, 47.9184 + i * 0.001, 106.9177).build()));
    }
  }

  @Test
  void noPositionNoFixOutOfRangeSpeed() {
    assertEquals(PositionQuality.POSITION_QUALITY_NO_POSITION, feed(at(0).clearPosition().build()));
    TelemetryRecord noFix = at(0).build();
    assertEquals(
        PositionQuality.POSITION_QUALITY_NO_FIX,
        feed(
            noFix.toBuilder()
                .setPosition(noFix.getPosition().toBuilder().setValid(false))
                .build()));
    assertEquals(PositionQuality.POSITION_QUALITY_OUT_OF_RANGE, feed(at(0, 0, 0).build()));
    assertEquals(PositionQuality.POSITION_QUALITY_OUT_OF_RANGE, feed(at(0, 91, 10).build()));
    assertEquals(
        PositionQuality.POSITION_QUALITY_OUT_OF_RANGE, feed(at(0, Double.NaN, 10).build()));
    TelemetryRecord fast = at(0).build();
    assertEquals(
        PositionQuality.POSITION_QUALITY_SPEED,
        feed(
            fast.toBuilder()
                .setPosition(fast.getPosition().toBuilder().setSpeedKmh(1200))
                .build()));
    assertNull(state, "шүүгдсэн цэг лавлах болохгүй");
  }

  @Test
  void singleJumpIsFlaggedAndTrackContinues() {
    assertEquals(PositionQuality.POSITION_QUALITY_OK, feed(at(0).build()));
    // 10 сек дотор ~600 км (checksum-гүй пакетын эвдрэл).
    assertEquals(PositionQuality.POSITION_QUALITY_JUMP, feed(at(10, 43.0, 106.9).build()));
    assertEquals(PositionQuality.POSITION_QUALITY_OK, feed(at(20, 47.9190, 106.9177).build()));
    assertNotNull(state);
    assertEquals(47.9190, state.lat(), 1e-9);
  }

  @Test
  void consistentNewLocationIsAcceptedAfterConfirmation() {
    // Эхний цэг өөрөө буруу байсан: машин үнэндээ өөр газар.
    assertEquals(PositionQuality.POSITION_QUALITY_OK, feed(at(0, 43.0, 106.9).build()));
    assertEquals(PositionQuality.POSITION_QUALITY_JUMP, feed(at(10).build()));
    assertEquals(PositionQuality.POSITION_QUALITY_OK, feed(at(20, 47.9185, 106.9177).build()));
    assertEquals(PositionQuality.POSITION_QUALITY_OK, feed(at(30, 47.9186, 106.9177).build()));
  }

  @Test
  void inconsistentJumpsAreAllRejected() {
    assertEquals(PositionQuality.POSITION_QUALITY_OK, feed(at(0).build()));
    assertEquals(PositionQuality.POSITION_QUALITY_JUMP, feed(at(10, 43.0, 100.0).build()));
    assertEquals(PositionQuality.POSITION_QUALITY_JUMP, feed(at(20, 50.0, 115.0).build()));
    assertEquals(PositionQuality.POSITION_QUALITY_JUMP, feed(at(30, 44.0, 90.0).build()));
    assertEquals(PositionQuality.POSITION_QUALITY_OK, feed(at(40, 47.9186, 106.9177).build()));
  }

  @Test
  void staleReferenceIsNotJudged() {
    assertEquals(PositionQuality.POSITION_QUALITY_OK, feed(at(0).build()));
    // 2 цагийн дараа 600 км — ачааны машинаар зөөсөн байж болно.
    assertEquals(PositionQuality.POSITION_QUALITY_OK, feed(at(7200, 43.0, 106.9).build()));
  }

  @Test
  void lateRecordIsCheckedButDoesNotMoveReference() {
    assertEquals(PositionQuality.POSITION_QUALITY_OK, feed(at(600).build()));
    // Хар хайрцгийн хуучин цэг, ойрхон — OK, лавлах өөрчлөгдөхгүй.
    assertEquals(PositionQuality.POSITION_QUALITY_OK, feed(at(590, 47.9183, 106.9177).build()));
    assertNotNull(state);
    assertEquals(TestTime.ms(600), state.timeMs());
    // Хуучин, хол — JUMP.
    assertEquals(PositionQuality.POSITION_QUALITY_JUMP, feed(at(595, 43.0, 106.9).build()));
  }

  @Test
  void futureDeviceTimeUsesServerTime() {
    TelemetryRecord r =
        at(0).setDeviceTimeStatus(DeviceTimeStatus.DEVICE_TIME_STATUS_FUTURE).build();
    feed(r);
    assertNotNull(state);
    assertEquals(TestTime.ms(0) + 300, state.timeMs());
  }

  @Test
  void distance() {
    // Улаанбаатар → Дархан шулуунаар ≈ 190 км
    double m = QualityFilter.distanceM(47.9184, 106.9177, 49.4867, 105.9228);
    assertEquals(190_000, m, 10_000);
  }

  /** TestRecords.T0-оос мс. */
  static final class TestTime {
    static long ms(long seconds) {
      return mn.nomada.stream.TestRecords.T0.plusSeconds(seconds).toEpochMilli();
    }
  }

  /** Хол байгаа нь хангалтгүй: тэр хугацаанд 300 км/ц-ээс хурдан явсан бол л үсрэлт. */
  @Test
  void jumpIsDecidedBySpeedNotDistance() {
    // 0.01° өргөрөг ≈ 1112 м: 14 секундэд 286 км/ц, 13 секундэд 308 км/ц.
    assertEquals(PositionQuality.POSITION_QUALITY_OK, feed(at(0, 47.9, 106.9).build()));
    assertEquals(PositionQuality.POSITION_QUALITY_OK, feed(at(14, 47.91, 106.9).build()));
    assertEquals(PositionQuality.POSITION_QUALITY_JUMP, feed(at(27, 47.92, 106.9).build()));
    // 10 минутын чимээгүйн дараа 20 км зөрсөн нь хэвийн.
    assertEquals(PositionQuality.POSITION_QUALITY_OK, feed(at(614, 48.09, 106.9).build()));
  }

  /** 500 м хүртэлх савлалтыг хурдаар шүүхгүй: ижил секундэд хоёр цэг ирж болно. */
  @Test
  void shortHopsAreNeverJumps() {
    assertEquals(PositionQuality.POSITION_QUALITY_OK, feed(at(0, 47.9, 106.9).build()));
    assertEquals(PositionQuality.POSITION_QUALITY_OK, feed(at(0, 47.9044, 106.9).build()));
    assertEquals(PositionQuality.POSITION_QUALITY_JUMP, feed(at(0, 47.909, 106.9).build()));
  }
}
