package mn.nomada.gateway.kafka;

import java.util.concurrent.CompletableFuture;

/** Kafka руу бичих. Future нь брокер {@code acks=all}-аар баталгаажуулсны дараа л амжилттай. */
public interface RecordSink extends AutoCloseable {

  CompletableFuture<Void> send(String topic, String key, byte[] value);

  @Override
  void close();
}
