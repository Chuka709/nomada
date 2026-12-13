package mn.nomada.sim.client;

import java.net.InetAddress;
import java.time.Duration;
import java.util.List;
import mn.nomada.sim.proto.Protocol;

/**
 * Симуляцийн тохиргоо.
 *
 * @param duration бичлэг үүсгэх хугацаа; {@link Duration#ZERO} бол зогсоох хүртэл
 * @param drainTimeout үүсгэлт зогссоны дараа буфер хоослогдохыг хүлээх дээд хугацаа
 * @param rampPerSecond секундэд шинээр холбогдох төхөөрөмжийн тоо (accept шуургаас сэргийлнэ)
 * @param sourceAddresses эх IP-ууд; нэг IP-ээс нэг порт руу ~28k холболтын хязгаартай
 * @param bufferCapacity төхөөрөмжийн хар хайрцагт багтах бичлэг; дүүрвэл хамгийн хуучнаа хаяна
 * @param maxBatch нэг пакетад орох дээд бичлэг (1–255; протоколын хязгаараас хэтрэхгүй)
 */
public record SimConfig(
    String host,
    int port,
    int count,
    Protocol protocol,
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
    Duration reportEvery,
    Scenario scenario) {

  /** {@code normal} горим. */
  public SimConfig(
      String host,
      int port,
      int count,
      Protocol protocol,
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
    this(
        host,
        port,
        count,
        protocol,
        interval,
        duration,
        drainTimeout,
        rampPerSecond,
        sourceAddresses,
        bufferCapacity,
        maxBatch,
        ackTimeout,
        reconnectMin,
        reconnectMax,
        imeiBase,
        seed,
        reportEvery,
        Scenario.NORMAL);
  }

  public SimConfig {
    sourceAddresses = List.copyOf(sourceAddresses);
    require(count >= 1 && count <= 1_000_000, "count 1–1000000");
    require(port >= 1 && port <= 65_535, "port 1–65535");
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
    require(
        !scenario.mode().disrupts()
            || duration.isZero()
            || duration.compareTo(scenario.at().plus(scenario.outage())) > 0,
        "--at + --outage нь --duration-аас бага байх ёстой (тасралт үүсгэлтийн дотор)");
    // Ramp дуусаагүй үед тасалбал reconnect_ms/flush_ms нь ramp-ийн хугацааг хэмжинэ.
    long rampMs = (long) count * 1_000 / rampPerSecond;
    require(
        !scenario.mode().disrupts() || scenario.at().toMillis() > rampMs,
        "--at нь бүх төхөөрөмж холбогдох хугацаанаас ("
            + rampMs
            + " мс = count / --ramp) их байх ёстой");
  }

  private static void require(boolean ok, String message) {
    if (!ok) {
      throw new IllegalArgumentException(message);
    }
  }
}
