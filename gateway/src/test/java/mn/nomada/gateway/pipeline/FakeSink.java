package mn.nomada.gateway.pipeline;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import mn.nomada.gateway.kafka.RecordSink;
import org.jspecify.annotations.Nullable;

/** Kafka-гийн оронд: бичлэгийг хадгалж, баталгааг тест өөрөө өгнө. */
final class FakeSink implements RecordSink {

  @SuppressWarnings("ArrayRecordComponent")
  record Sent(String topic, String key, byte[] value, CompletableFuture<Void> future) {}

  final List<Sent> sent = new ArrayList<>();
  boolean autoComplete;
  @Nullable RuntimeException throwOnSend;

  @Override
  public CompletableFuture<Void> send(String topic, String key, byte[] value) {
    if (throwOnSend != null) {
      throw throwOnSend;
    }
    CompletableFuture<Void> future = new CompletableFuture<>();
    sent.add(new Sent(topic, key, value, future));
    if (autoComplete) {
      future.complete(null);
    }
    return future;
  }

  List<Sent> topic(String topic) {
    return sent.stream().filter(s -> s.topic().equals(topic)).toList();
  }

  void completeAll() {
    sent.forEach(s -> s.future().complete(null));
  }

  @Override
  public void close() {}
}
