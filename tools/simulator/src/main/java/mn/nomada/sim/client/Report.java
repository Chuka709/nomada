package mn.nomada.sim.client;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.stream.Collectors;

/**
 * Симуляцийн эцсийн дүн.
 *
 * @param buffered төхөөрөмжүүдийн хар хайрцагт ACK-гүй үлдсэн бичлэг (хоослох хугацаанд амжаагүй)
 * @param dropped хар хайрцаг дүүрч хаягдсан бичлэг
 * @param serverAck {@code false} (GT06) бол {@code acked} нь «TCP-д бичигдсэн» — сервер хүлээн
 *     авсныг төхөөрөмж мэдэхгүй; бодит алдагдлыг серверийн тоотой тулгаж үзнэ
 * @param malformedAccepted gateway CRC эвдэрсэн пакетын бичлэгийг баталгаажуулсан тоо — 0 байх
 *     ёстой
 * @param malformedRejected хаасан, алдааны хариу эсвэл 0 бичлэгийн баталгаа өгсөн (зөв)
 * @param malformedUnanswered 2 сек хариугүй (GT06-д хэвийн; бусдад gateway юу хийснийг шалгана)
 * @param reconnectMs {@code blackbox}/{@code storm}: сүлжээ сэргэснээс бүх төхөөрөмж дахин
 *     холбогдох хүртэл; хэмжээгүй бол -1
 * @param flushMs {@code blackbox}/{@code storm}: сүлжээ сэргэснээс тасарсан төхөөрөмж бүр дахин
 *     нэвтэрч хар хайрцгаа бүрэн хоослох хүртэл; хэмжээгүй бол -1
 */
public record Report(
    String protocol,
    String mode,
    boolean serverAck,
    String transport,
    int devices,
    long elapsedMs,
    long generated,
    long acked,
    long buffered,
    long dropped,
    long packetsSent,
    long connects,
    long connectFailures,
    long disconnects,
    long ackTimeouts,
    long ackMismatches,
    long loginRejected,
    long ackP50Us,
    long ackP99Us,
    long ackMaxUs,
    long late,
    long malformedSent,
    long malformedAccepted,
    long malformedRejected,
    long malformedUnanswered,
    long disrupted,
    long reconnectMs,
    long flushMs) {

  /** Үүссэн бүх бичлэг ACK авсан: хаягдаагүй, буферт үлдээгүй. */
  public boolean lossless() {
    return generated > 0 && dropped == 0 && buffered == 0 && acked == generated;
  }

  public String toJson() {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("protocol", '"' + protocol + '"');
    m.put("mode", '"' + mode + '"');
    m.put("server_ack", serverAck);
    m.put("transport", '"' + transport + '"');
    m.put("devices", devices);
    m.put("elapsed_ms", elapsedMs);
    m.put("generated", generated);
    m.put("acked", acked);
    m.put("buffered", buffered);
    m.put("dropped", dropped);
    m.put("lossless", lossless());
    m.put("packets_sent", packetsSent);
    m.put("connects", connects);
    m.put("connect_failures", connectFailures);
    m.put("disconnects", disconnects);
    m.put("ack_timeouts", ackTimeouts);
    m.put("ack_mismatches", ackMismatches);
    m.put("login_rejected", loginRejected);
    m.put("ack_p50_us", ackP50Us);
    m.put("ack_p99_us", ackP99Us);
    m.put("ack_max_us", ackMaxUs);
    m.put("late", late);
    m.put("malformed_sent", malformedSent);
    m.put("malformed_accepted", malformedAccepted);
    m.put("malformed_rejected", malformedRejected);
    m.put("malformed_unanswered", malformedUnanswered);
    m.put("disrupted", disrupted);
    m.put("reconnect_ms", reconnectMs);
    m.put("flush_ms", flushMs);
    return m.entrySet().stream()
        .map(e -> "  \"" + e.getKey() + "\": " + e.getValue())
        .collect(Collectors.joining(",\n", "{\n", "\n}"));
  }
}
