package mn.nomada.stream.alerts;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.stream.LongStream;
import org.junit.jupiter.api.Test;

class OutageGuardTest {

  private static final long T = 1_800_000_000_000L;

  private static OutageGuard guard(int active, List<Long> silent) {
    OutageGuard g = new OutageGuard();
    // Хоёр partition: нийлбэрээр шийднэ.
    g.report(0, new OutageGuard.Part(active, List.of()));
    g.report(1, new OutageGuard.Part(0, silent));
    return g;
  }

  private static List<Long> together(int n) {
    return LongStream.range(0, n).map(i -> T + i * 1000).boxed().toList();
  }

  @Test
  void manyUnitsSilentTogetherIsAnOutage() {
    assertTrue(guard(70, together(30)).outage(T));
    assertFalse(guard(970, together(30)).outage(T));
    // Өөр өөр цагт тасарсан бол тус тусдаа.
    assertFalse(
        guard(70, LongStream.range(0, 30).map(i -> T + i * 600_000).boxed().toList()).outage(T));
  }

  @Test
  void smallFleetNeedsAMajority() {
    assertTrue(guard(1, together(3)).outage(T));
    assertFalse(guard(4, together(3)).outage(T));
    assertFalse(guard(0, together(2)).outage(T));
  }

  @Test
  void closedPartitionIsForgotten() {
    OutageGuard g = guard(0, together(5));
    g.remove(1);
    assertFalse(g.outage(T));
  }

  /** «Зэрэг» нь ±3 минут, хоёр захыг оруулна. */
  @Test
  void togetherMeansWithinThreeMinutesInclusive() {
    long m3 = 3 * 60_000;
    assertTrue(guard(0, List.of(T - m3, T, T + m3)).outage(T));
    assertFalse(guard(0, List.of(T - m3 - 1, T, T + m3)).outage(T));
    assertFalse(guard(0, List.of(T - m3, T, T + m3 + 1)).outage(T));
  }

  /** Яг ижил миллисекундэд тасарсан машин бүр тоологдоно (gateway унахад ийм болдог). */
  @Test
  void sameInstantIsCountedOnceEach() {
    long m3 = 3 * 60_000;
    List<Long> edge = List.of(T - m3, T - m3, T - m3, T - m3, T - m3);
    assertTrue(guard(4, edge).outage(T));
    assertFalse(guard(5, edge).outage(T));
    List<Long> late = List.of(T + m3 + 1, T + m3 + 1, T + m3 + 1, T + m3 + 1, T + m3 + 1);
    assertFalse(guard(0, late).outage(T));
  }

  /** Босго: 20 машин ба 20%-иас олон, эсвэл 3 машин ба талаас олон. */
  @Test
  void thresholdsAreStrict() {
    assertFalse(guard(80, together(20)).outage(T));
    assertTrue(guard(79, together(20)).outage(T));
    assertFalse(guard(60, together(19)).outage(T));
    assertFalse(guard(3, together(3)).outage(T));
    assertTrue(guard(2, together(3)).outage(T));
  }
}
