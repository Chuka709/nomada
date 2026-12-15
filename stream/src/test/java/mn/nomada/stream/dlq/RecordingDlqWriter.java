package mn.nomada.stream.dlq;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.header.Header;
import org.apache.kafka.common.header.Headers;
import org.jspecify.annotations.Nullable;

/** Тестэд: DLQ-д бичсэнийг санах; {@code fail} бол бичихгүй шидэнэ (Kafka унасан). */
public final class RecordingDlqWriter implements DlqWriter {

  public final List<ProducerRecord<String, byte[]>> written = new ArrayList<>();
  public volatile boolean fail;

  @Override
  public synchronized void write(List<ProducerRecord<String, byte[]>> records) throws Exception {
    if (fail) {
      throw new java.io.IOException("dlq: kafka унасан (тест)");
    }
    written.addAll(records);
  }

  public static @Nullable String header(Headers headers, String key) {
    Header h = headers.lastHeader(key);
    return h == null ? null : new String(h.value(), StandardCharsets.UTF_8);
  }
}
