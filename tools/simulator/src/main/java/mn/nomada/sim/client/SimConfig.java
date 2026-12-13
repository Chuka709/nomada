package mn.nomada.sim.client;

import java.net.InetAddress;
import java.time.Duration;
import java.util.List;
import mn.nomada.sim.teltonika.TeltonikaCodec;

/**
 * Симуляцийн тохиргоо.
 *
 * @param duration бичлэг үүсгэх хугацаа; {@link Duration#ZERO} бол зогсоох хүртэл
 * @param drainTimeout үүсгэлт зогссоны дараа буфер хоослогдохыг хүлээх дээд хугацаа
 * @param rampPerSecond секундэд шинээр холбогдох төхөөрөмжийн тоо (accept шуургаас сэргийлнэ)
 * @param sourceAddresses эх IP-ууд; нэг IP-ээс нэг порт руу ~28k холболтын хязгаартай
 * @param bufferCapacity төхөөрөмжийн хар хайрцагт багтах бичлэг; дүүрвэл хамгийн хуучнаа хаяна
 * @param maxBatch нэг пакетад орох дээд бичлэг (1–255)
 */
public record SimConfig(
    String host,
    int port,
    int count,
    int codec,
    Duration interval,
    Duration duration,
    Duration drainTimeout,
    int rampPerSecond,
    List<InetAddress> sourceAddresses,
    int bufferCapacity,
    int maxBatch,
    Duration ackTimeout,
    Duration reconnectMin,
    Duration reconnectMax,
    long imeiBase,
    long seed,
    Duration reportEvery) {

  public SimConfig {
    sourceAddresses = List.copyOf(sourceAddresses);
    require(count >= 1 && count <= 1_000_000, "count 1–1000000");
    require(port >= 1 && port <= 65_535, "port 1–65535");
    require(codec == TeltonikaCodec.CODEC_8 || codec == TeltonikaCodec.CODEC_8E, "codec 8 | 8e");
    require(interval.toMillis() >= 10, "interval ≥ 10ms");
    require(!duration.isNegative() && !drainTimeout.isNegative(), "хугацаа сөрөг биш");
    require(rampPerSecond >= 1, "ramp ≥ 1");
    require(bufferCapacity >= 1, "buffer ≥ 1");
    require(maxBatch >= 1 && maxBatch <= 255, "batch 1–255");
    require(ackTimeout.toMillis() >= 100, "ack-timeout ≥ 100ms");
    require(
        reconnectMin.toMillis() >= 10 && reconnectMax.compareTo(reconnectMin) >= 0,
        "reconnect-min ≥ 10ms, reconnect-max ≥ reconnect-min");
    require(reportEvery.toMillis() >= 100, "report ≥ 100ms");
  }

  private static void require(boolean ok, String message) {
    if (!ok) {
      throw new IllegalArgumentException(message);
    }
  }
}
