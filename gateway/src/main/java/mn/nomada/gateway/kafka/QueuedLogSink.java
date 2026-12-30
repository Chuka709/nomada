package mn.nomada.gateway.kafka;

import java.time.Duration;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.LongAdder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Хязгаартай дараалал + нэг thread. Kafka-гийн {@code send()} metadata, буфер хүлээж 1 с хүртэл
 * зогсож болдог: Kafka унахад бүх холболт зэрэг хаагдаж, холболт бүр event loop-ийг 1 с барихаас
 * сэргийлнэ. Дараалал дүүрвэл бичлэгийг хаяж тоолно.
 */
public final class QueuedLogSink implements LogSink {

  private static final Logger LOG = LoggerFactory.getLogger(QueuedLogSink.class);

  /** ~300 байт/бичлэг → ≤ 20 MB. */
  public static final int DEFAULT_CAPACITY = 50_000;

  private static final long POLL_MILLIS = 100;

  @SuppressWarnings("ArrayRecordComponent") // value-г харьцуулахгүй
  private record Entry(String topic, String key, byte[] value) {}

  private final RecordSink sink;
  private final LongAdder dropped;
  private final ArrayBlockingQueue<Entry> queue;
  private final Thread worker;
  private volatile boolean closing;

  public QueuedLogSink(RecordSink sink, LongAdder dropped) {
    this(sink, dropped, DEFAULT_CAPACITY);
  }

  QueuedLogSink(RecordSink sink, LongAdder dropped, int capacity) {
    this.sink = sink;
    this.dropped = dropped;
    this.queue = new ArrayBlockingQueue<>(capacity);
    this.worker = Thread.ofPlatform().daemon().name("log-sink").start(this::run);
  }

  @Override
  public void offer(String topic, String key, byte[] value) {
    if (closing || !queue.offer(new Entry(topic, key, value))) {
      dropped.increment();
    }
  }

  private void run() {
    try {
      while (true) {
        Entry entry = queue.poll(POLL_MILLIS, TimeUnit.MILLISECONDS);
        if (entry != null) {
          send(entry);
        } else if (closing) {
          return;
        }
      }
    } catch (InterruptedException e) {
      dropped.add(queue.size());
    }
  }

  private void send(Entry entry) {
    try {
      sink.send(entry.topic(), entry.key(), entry.value())
          .whenComplete((ignored, error) -> {
            if (error != null) {
              failed(error);
            }
          });
    } catch (RuntimeException e) {
      failed(e);
    }
  }

  private void failed(Throwable error) {
    dropped.increment();
    LOG.debug("бичиж чадсангүй: {}", error.toString());
  }

  /**
   * Дараалалд байгааг {@code timeout} хүртэл илгээнэ. {@link RecordSink}-ийг хаахаас өмнө дуудна.
   */
  public void close(Duration timeout) throws InterruptedException {
    closing = true;
    if (!worker.join(timeout)) {
      worker.interrupt();
      worker.join(Duration.ofSeconds(2));
    }
  }
}
