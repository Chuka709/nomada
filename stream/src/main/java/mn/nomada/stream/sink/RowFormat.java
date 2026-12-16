package mn.nomada.stream.sink;

import com.google.protobuf.InvalidProtocolBufferException;
import java.io.IOException;
import java.io.OutputStream;
import mn.nomada.stream.dlq.Dlq;
import org.jspecify.annotations.Nullable;

/**
 * Kafka мессеж → ClickHouse-ийн нэг хүснэгтийн JSONEachRow мөр. {@link ClickHouseSink} нэг формат
 * (нэг topic → нэг хүснэгт) хэрэглэнэ.
 */
public interface RowFormat<T> {

  /** Бичих боломжгүй мөрийн DLQ шалтгаан. */
  record Rejection(Dlq.Reason reason, String detail) {}

  /** ClickHouse-ийн хүснэгт. */
  String table();

  /** Protobuf задлах. Задрахгүй бол мессеж DLQ-д очно. */
  T parse(byte[] value) throws InvalidProtocolBufferException;

  /**
   * Бичих боломжгүй бол шалтгаан (ClickHouse бүх багцыг татгалзах утга, жишээ нь UUID буруу) —
   * мессеж DLQ-д очно; боломжтой бол {@code null}.
   */
  @Nullable Rejection invalid(T row);

  /** Нэг мөр (төгсгөлд мөр шилжүүлэгтэй). */
  void write(T row, OutputStream out) throws IOException;

  /** Лог: татгалзагдсан мөрийг таних. */
  String describe(T row);
}
