package mn.nomada.stream.dlq;

import java.util.List;
import org.apache.kafka.clients.producer.ProducerRecord;

/**
 * DLQ руу бичих. {@link #write} буцахад бүх бичлэг Kafka-д {@code acks=all} баталгаажсан байна —
 * дуудагч үүний дараа л эх offset-ийг commit хийнэ (алгассан мессеж алдагдахгүй).
 */
public interface DlqWriter extends AutoCloseable {

  void write(List<ProducerRecord<String, byte[]>> records) throws Exception;

  @Override
  default void close() {}
}
