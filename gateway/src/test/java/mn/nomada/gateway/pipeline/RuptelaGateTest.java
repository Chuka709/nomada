package mn.nomada.gateway.pipeline;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.ByteBuffer;
import java.util.HexFormat;
import java.util.List;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.protocol.RuptelaSpec;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.junit.jupiter.api.Test;
import org.traccar.helper.Checksum;

class RuptelaGateTest {

  private static final byte[] ACK = HexFormat.of().parseHex("0002640113bc");

  private final GateHarness gate = new GateHarness(new RuptelaSpec());

  /** Бичлэгийн пакет (команд 1/68), урт ба CRC нь зөв. */
  private static List<byte[]> recordVectors() throws Exception {
    return GateHarness.vectorLines("ruptela").stream()
        .map(HexFormat.of()::parseHex)
        .filter(f ->
            (f[10] == 1 || f[10] == 68)
                && (ByteBuffer.wrap(f).getShort(0) & 0xFFFF) == f.length - 4)
        .toList();
  }

  private static String imei(byte[] frame) {
    return String.format("%015d", ByteBuffer.wrap(frame).getLong(2));
  }

  private byte[] registered(byte[] frame) {
    Teltonika.register(gate.registry, imei(frame), true, 1);
    return frame;
  }

  /** {@code payload}-д урт ба CRC-16/KERMIT нэмнэ. */
  static byte[] frame(byte[] payload) {
    ByteBuffer out = ByteBuffer.allocate(payload.length + 4);
    out.putShort((short) payload.length).put(payload);
    out.putShort((short) Checksum.crc16(Checksum.CRC16_KERMIT, ByteBuffer.wrap(payload)));
    return out.array();
  }

  @Test
  void ackOnlyAfterKafka() throws Exception {
    byte[] records = registered(recordVectors().get(0));
    gate.send(records);
    assertFalse(gate.channel.config().isAutoRead());
    assertNull(gate.reply(), "Traccar ACK бичсэн ч Kafka-гийн өмнө явахгүй");
    gate.complete();
    assertArrayEquals(ACK, gate.reply());
    assertEquals(1, gate.topic(Topics.RAW_PACKETS).size());
    assertFalse(gate.topic(Topics.TELEMETRY_DECODED).isEmpty());
    assertTrue(gate.channel.config().isAutoRead());
  }

  @Test
  void crcMismatchIsRecordedAndCloses() throws Exception {
    byte[] records = registered(recordVectors().get(0)).clone();
    records[20] ^= 0x01;
    gate.send(records);
    gate.complete();
    assertNull(gate.reply());
    assertFalse(gate.channel.isActive());
    assertEquals(UndecodedReason.UNDECODED_REASON_CRC_MISMATCH, gate.undecoded(0).getReason());
    assertTrue(gate.topic(Topics.TELEMETRY_DECODED).isEmpty());
  }

  @Test
  void unknownDeviceIsRejected() throws Exception {
    gate.send(recordVectors().get(0)); // бүртгээгүй IMEI
    gate.complete();
    assertNull(gate.reply());
    assertFalse(gate.channel.isActive());
    assertEquals(UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE, gate.undecoded(0).getReason());
  }

  /** ADR-0009: CRC зөв, Traccar задалж чадахгүй → raw.undecoded-ийн дараа ACK, холболт үлдэнэ. */
  @Test
  void undecodableRecordsAreAcknowledgedAfterKafka() throws Exception {
    ByteBuffer payload = ByteBuffer.allocate(11);
    payload.putLong(Long.parseLong(Teltonika.IMEI)).put((byte) 1).put((byte) 0).put((byte) 5);
    gate.send(frame(payload.array())); // 5 бичлэг гэсэн ч өгөгдөлгүй
    assertNull(gate.reply());
    gate.complete();
    assertArrayEquals(ACK, gate.reply());
    assertEquals(UndecodedReason.UNDECODED_REASON_PARSE_ERROR, gate.undecoded(0).getReason());
    assertTrue(gate.channel.isActive());
  }

  @Test
  void heartbeatIsAnsweredAndNotStored() throws Exception {
    ByteBuffer payload = ByteBuffer.allocate(9);
    payload.putLong(Long.parseLong(Teltonika.IMEI)).put((byte) 16);
    gate.send(frame(payload.array()));
    byte[] reply = gate.reply();
    assertTrue(reply != null && reply[2] == 100 + 16, "heartbeat-ийн хариу шууд");
    assertTrue(gate.sink.sent.isEmpty(), "heartbeat Kafka-д бичигдэхгүй");
    assertTrue(gate.channel.isActive());
  }

  /** Traccar-ийн бодит бичлэгийн пакетууд: бүгд Kafka-гийн дараа ACK авна. */
  @Test
  void traccarVectors() throws Exception {
    gate.sink.autoComplete = true;
    List<byte[]> vectors = recordVectors();
    assertTrue(vectors.size() >= 8, "вектор: " + vectors.size());
    for (byte[] records : vectors) {
      gate.newChannel();
      gate.send(registered(records));
      String name = HexFormat.of().formatHex(records, 0, 12);
      assertArrayEquals(ACK, gate.reply(), name);
      assertTrue(gate.channel.isActive(), name);
    }
    assertTrue(gate.topic(Topics.RAW_UNDECODED).isEmpty());
  }
}
