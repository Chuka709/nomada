package mn.nomada.gateway.kafka;

/**
 * Алдагдаж болох бичлэг (холболтын түүх, ADR-0046). Дуудсан thread-ийг хэзээ ч хүлээлгэхгүй; ACK,
 * телеметр үүнээс хамаарахгүй.
 */
@FunctionalInterface
public interface LogSink {

  /** Хаашаа ч бичихгүй: дахин задлалт (Redecoder), тест, topic үүсээгүй үед. */
  LogSink NONE = (topic, key, value) -> {};

  void offer(String topic, String key, byte[] value);
}
