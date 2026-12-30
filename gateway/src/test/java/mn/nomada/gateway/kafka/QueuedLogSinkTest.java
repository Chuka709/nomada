package mn.nomada.gateway.kafka;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.LongAdder;
import org.junit.jupiter.api.Test;

/** ADR-0046: холболтын түүх телеметрийг саатуулахгүй. */
class QueuedLogSinkTest {

  private final LongAdder dropped = new LongAdder();

  private abstract static class Sink implements RecordSink {
    final List<String> keys = new CopyOnWriteArrayList<>();

    @Override
    public void close() {}
  }

  @Test
  void sendsInOrderAndFlushesOnClose() throws Exception {
    Sink sink =
        new Sink() {
          @Override
          public CompletableFuture<Void> send(String topic, String key, byte[] value) {
            keys.add(key);
            return CompletableFuture.completedFuture(null);
          }
        };
    QueuedLogSink log = new QueuedLogSink(sink, dropped);
    for (int i = 0; i < 100; i++) {
      log.offer("t", String.valueOf(i), new byte[0]);
    }
    log.close(Duration.ofSeconds(5));
    assertEquals(100, sink.keys.size());
    assertEquals("99", sink.keys.get(99));
    log.offer("t", "хожуу", new byte[0]);
    assertEquals(1, dropped.sum());
  }

  /** Kafka гацсан: дуудсан thread (event loop) хүлээхгүй, багтаамжаас хэтэрсэн нь тоологдоно. */
  @Test
  void callerNeverWaitsForKafka() throws Exception {
    CountDownLatch blocked = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    Sink sink =
        new Sink() {
          @Override
          public CompletableFuture<Void> send(String topic, String key, byte[] value) {
            blocked.countDown();
            try {
              release.await();
            } catch (InterruptedException e) {
              Thread.currentThread().interrupt();
            }
            return CompletableFuture.completedFuture(null);
          }
        };
    QueuedLogSink log = new QueuedLogSink(sink, dropped, 10);
    log.offer("t", "эхний", new byte[0]);
    blocked.await();
    assertTimeoutPreemptively(
        Duration.ofSeconds(2),
        () -> {
          for (int i = 0; i < 1000; i++) {
            log.offer("t", "k", new byte[0]);
          }
        });
    assertEquals(990, dropped.sum());
    release.countDown();
    log.close(Duration.ofSeconds(5));
  }

  @Test
  void failuresAreCountedAndDoNotStopTheWorker() throws Exception {
    Sink sink =
        new Sink() {
          @Override
          public CompletableFuture<Void> send(String topic, String key, byte[] value) {
            keys.add(key);
            if (key.equals("шидэх")) {
              throw new IllegalStateException("буфер дүүрсэн");
            }
            return key.equals("алдаа")
                ? CompletableFuture.failedFuture(new IllegalStateException("брокер"))
                : CompletableFuture.completedFuture(null);
          }
        };
    QueuedLogSink log = new QueuedLogSink(sink, dropped);
    log.offer("t", "шидэх", new byte[0]);
    log.offer("t", "алдаа", new byte[0]);
    log.offer("t", "зүгээр", new byte[0]);
    log.close(Duration.ofSeconds(5));
    assertEquals(List.of("шидэх", "алдаа", "зүгээр"), sink.keys);
    assertEquals(2, dropped.sum());
  }
}
