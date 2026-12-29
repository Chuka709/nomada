package mn.nomada.stream.health;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Duration;
import java.util.Map;
import mn.nomada.stream.health.StallDetector.Offsets;
import org.apache.kafka.common.TopicPartition;
import org.junit.jupiter.api.Test;

class StallDetectorTest {

  private static final TopicPartition P0 = new TopicPartition("telemetry.decoded", 0);
  private static final TopicPartition P1 = new TopicPartition("telemetry.decoded", 1);
  private static final long MIN = 60_000;

  private final StallDetector d = new StallDetector(Duration.ofMinutes(5));

  @Test
  void laggingPartitionWithoutProgressFiresAfterTimeout() {
    for (int i = 0; i <= 4; i++) {
      assertFalse(
          d.observe(Map.of(P0, new Offsets(100, 0, 500)), i * MIN).isPresent(), "minute " + i);
    }
    var r = d.observe(Map.of(P0, new Offsets(100, 0, 500)), 5 * MIN);
    assertTrue(r.isPresent());
    assertTrue(r.get().contains("telemetry.decoded-0"), r.get());
  }

  @Test
  void progressResetsTheClock() {
    d.observe(Map.of(P0, new Offsets(100, 0, 500)), 0);
    d.observe(Map.of(P0, new Offsets(100, 0, 500)), 4 * MIN);
    d.observe(Map.of(P0, new Offsets(101, 0, 500)), 5 * MIN); // урагшилсан
    assertFalse(d.observe(Map.of(P0, new Offsets(101, 0, 500)), 9 * MIN).isPresent());
    assertTrue(d.observe(Map.of(P0, new Offsets(101, 0, 500)), 10 * MIN).isPresent());
  }

  @Test
  void expiredRecordsAreNotStalledUntilNewOnesArrive() {
    // Retention committed-оос хойших бичлэгийг устгасан: хоосон, эсвэл consumer end рүү үсэрсэн.
    for (int i = 0; i <= 20; i++) {
      var o = Map.of(P0, new Offsets(100, 500, 500), P1, new Offsets(100, 300, 500));
      assertFalse(d.observe(o, i * MIN).isPresent(), "minute " + i);
    }
    var stuck = Map.of(P0, new Offsets(100, 500, 500), P1, new Offsets(100, 300, 510));
    assertFalse(d.observe(stuck, 24 * MIN).isPresent());
    assertTrue(d.observe(stuck, 25 * MIN).isPresent(), "шинэ бичлэгийг уншихгүй бол гацсан");
  }

  @Test
  void idlePartitionIsNotStalled() {
    for (int i = 0; i <= 20; i++) {
      assertFalse(d.observe(Map.of(P0, new Offsets(500, 0, 500)), i * MIN).isPresent());
    }
  }

  @Test
  void transactionMarkerGapIsNotStalled() {
    // Transaction-оор бичигдсэн topic: сүүлийн commit marker-ийн өмнө зогссон гүйцсэн consumer.
    for (int i = 0; i <= 20; i++) {
      assertFalse(d.observe(Map.of(P0, new Offsets(499, 0, 500)), i * MIN).isPresent());
    }
  }

  @Test
  void oneStuckPartitionFiresEvenWhenOthersProgress() {
    for (int i = 0; i < 5; i++) {
      assertFalse(
          d.observe(
                  Map.of(P0, new Offsets(100, 0, 500), P1, new Offsets(i * 10L, 0, 1000)), i * MIN)
              .isPresent());
    }
    var r = d.observe(Map.of(P0, new Offsets(100, 0, 500), P1, new Offsets(50, 0, 1000)), 5 * MIN);
    assertTrue(r.isPresent());
    assertTrue(r.get().contains("telemetry.decoded-0"), r.get());
  }

  @Test
  void unreachableKafkaDoesNotCount() {
    d.observe(Map.of(P0, new Offsets(100, 0, 500)), 0);
    d.observe(Map.of(P0, new Offsets(100, 0, 500)), 2 * MIN);
    d.unknown(); // Kafka 30 минут хүрэхгүй
    assertFalse(
        d.observe(Map.of(P0, new Offsets(100, 0, 500)), 32 * MIN).isPresent(), "цаг зогссон");
    assertFalse(d.observe(Map.of(P0, new Offsets(100, 0, 500)), 34 * MIN).isPresent());
    assertTrue(d.observe(Map.of(P0, new Offsets(100, 0, 500)), 35 * MIN).isPresent());
  }

  @Test
  void stateRestoreActivityResetsTheClock() {
    d.observe(Map.of(P0, new Offsets(100, 0, 500)), 0);
    d.observe(Map.of(P0, new Offsets(100, 0, 500)), 4 * MIN);
    d.progressElsewhere(); // changelog-оос сэргээж байна
    assertFalse(d.observe(Map.of(P0, new Offsets(100, 0, 500)), 8 * MIN).isPresent());
    assertTrue(d.observe(Map.of(P0, new Offsets(100, 0, 500)), 9 * MIN).isPresent());
  }

  @Test
  void revokedPartitionIsForgotten() {
    d.observe(Map.of(P0, new Offsets(100, 0, 500)), 0);
    d.observe(Map.of(P0, new Offsets(100, 0, 500)), 4 * MIN);
    d.observe(Map.of(P1, new Offsets(0, 0, 0)), 5 * MIN);
    assertFalse(
        d.observe(Map.of(P0, new Offsets(100, 0, 500)), 6 * MIN).isPresent(), "шинээр эхэлнэ");
  }

  @Test
  void rejectsNonPositiveTimeout() {
    assertThrows(IllegalArgumentException.class, () -> new StallDetector(Duration.ZERO));
  }
}
