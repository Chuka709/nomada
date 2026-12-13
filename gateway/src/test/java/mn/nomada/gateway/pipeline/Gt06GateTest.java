package mn.nomada.gateway.pipeline;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayOutputStream;
import java.util.HexFormat;
import java.util.List;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.protocol.Gt06Spec;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.junit.jupiter.api.Test;

class Gt06GateTest {

  private final GateHarness gate = new GateHarness(new Gt06Spec());

  /** {@code 78 78 | урт | протокол | агуулга | serial | CRC-ITU | 0D 0A}. */
  static byte[] frame(int protocol, byte[] content, int serial) {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    out.write(0x78);
    out.write(0x78);
    out.write(1 + content.length + 2 + 2);
    out.write(protocol);
    out.writeBytes(content);
    out.write(serial >> 8);
    out.write(serial);
    byte[] body = out.toByteArray();
    int crc = Gt06Spec.crcItu(body, 2, body.length - 2);
    out.write(crc >> 8);
    out.write(crc);
    out.write(0x0D);
    out.write(0x0A);
    return out.toByteArray();
  }

  static byte[] login(String imei) {
    return frame(0x01, HexFormat.of().parseHex("0" + imei), 1);
  }

  /** Heartbeat: төлөв, хүчдэл, GSM, сэрэмжлүүлэг/хэл (2). */
  static byte[] heartbeat() {
    return frame(0x13, new byte[] {0x46, 0x06, 0x04, 0x00, 0x02}, 2);
  }

  private List<byte[]> locationVectors() throws Exception {
    return GateHarness.vectorLines("gt06").stream()
        .map(HexFormat.of()::parseHex)
        .filter(f -> f[0] == 0x78 && f[3] == 0x12 && f.length > 20) // GPS-тэй байршил
        .toList();
  }

  private void loggedIn() {
    int sent = gate.sink.sent.size();
    gate.send(login(Teltonika.IMEI));
    byte[] reply = gate.reply();
    assertNotNull(reply, "нэвтрэлтийг Kafka-гүйгээр шууд зөвшөөрнө");
    assertEquals(0x01, reply[3]);
    assertEquals(sent, gate.sink.sent.size(), "нэвтрэлт Kafka-д бичигдэхгүй");
  }

  @Test
  void locationReplyWaitsForKafka() throws Exception {
    loggedIn();
    byte[] location = locationVectors().get(0);
    gate.send(location);
    assertFalse(gate.channel.config().isAutoRead());
    assertNull(gate.reply(), "Traccar байршилд хариу бичдэг ч Kafka-гийн өмнө явахгүй");
    gate.complete();
    byte[] reply = gate.reply();
    assertNotNull(reply);
    assertEquals(0x12, reply[3]);
    assertEquals(1, gate.topic(Topics.RAW_PACKETS).size());
    TelemetryRecord record =
        TelemetryRecord.parseFrom(gate.topic(Topics.TELEMETRY_DECODED).get(0).value());
    assertEquals("gt06", record.getProtocol());
    assertTrue(record.hasPosition());
    assertTrue(gate.channel.config().isAutoRead());
  }

  @Test
  void heartbeatAckWaitsForKafka() throws Exception {
    loggedIn();
    gate.send(heartbeat());
    assertNull(gate.reply(), "heartbeat-ийн хариу Kafka-гийн дараа");
    gate.complete();
    byte[] reply = gate.reply();
    assertNotNull(reply);
    assertEquals(0x13, reply[3]);
    TelemetryRecord record =
        TelemetryRecord.parseFrom(gate.topic(Topics.TELEMETRY_DECODED).get(0).value());
    assertFalse(record.hasPosition(), "heartbeat-д байршил алга, зөвхөн төлөв");
    assertFalse(record.getParamsMap().isEmpty());
  }

  @Test
  void crcMismatchIsRecordedAndCloses() throws Exception {
    loggedIn();
    byte[] location = locationVectors().get(0).clone();
    location[10] ^= 0x01;
    gate.send(location);
    gate.complete();
    assertFalse(gate.channel.isActive());
    assertEquals(UndecodedReason.UNDECODED_REASON_CRC_MISMATCH, gate.undecoded(0).getReason());
    assertTrue(gate.topic(Topics.TELEMETRY_DECODED).isEmpty());
  }

  @Test
  void wrongLengthFieldWithValidCrcIsAccepted() throws Exception {
    loggedIn();
    byte[] frame = heartbeat();
    frame[2] = (byte) (frame[2] + 1); // зарим төхөөрөмж уртыг буруу тоолдог
    int crc = Gt06Spec.crcItu(frame, 2, frame.length - 6);
    frame[frame.length - 4] = (byte) (crc >> 8);
    frame[frame.length - 3] = (byte) crc;
    gate.send(frame);
    gate.complete();
    assertTrue(gate.topic(Topics.RAW_UNDECODED).isEmpty());
    assertEquals(1, gate.topic(Topics.TELEMETRY_DECODED).size());
  }

  /** ADR-0009: CRC зөв, Traccar задалж чадахгүй → raw.undecoded-ийн дараа ACK, холболт үлдэнэ. */
  @Test
  void undecodableFrameIsAcknowledgedAfterKafka() throws Exception {
    loggedIn();
    byte[] location = locationVectors().get(0).clone();
    for (int i = 11; i < 15; i++) {
      location[i] = (byte) 0xFF; // өргөрөг хүрээнээс гадуур — Traccar exception шиднэ
    }
    int crc = Gt06Spec.crcItu(location, 2, location.length - 6);
    location[location.length - 4] = (byte) (crc >> 8);
    location[location.length - 3] = (byte) crc;
    gate.send(location);
    assertNull(gate.reply(), "ACK raw.undecoded Kafka-д бичигдсэний дараа");
    gate.complete();
    byte[] reply = gate.reply();
    assertNotNull(reply);
    assertEquals(0x12, reply[3]);
    assertEquals(location[location.length - 6], reply[4], "serial буцна");
    assertEquals(location[location.length - 5], reply[5]);
    int replyCrc = Gt06Spec.crcItu(reply, 2, reply.length - 6);
    assertEquals(replyCrc >> 8 & 0xFF, reply[reply.length - 4] & 0xFF);
    assertEquals(replyCrc & 0xFF, reply[reply.length - 3] & 0xFF);
    assertEquals(UndecodedReason.UNDECODED_REASON_PARSE_ERROR, gate.undecoded(0).getReason());
    assertTrue(gate.topic(Topics.TELEMETRY_DECODED).isEmpty());
    assertTrue(gate.channel.isActive(), "төхөөрөмж гацахгүй — холболт үлдэнэ");
    // Дараагийн зөв пакет хэвийн.
    gate.send(heartbeat());
    gate.complete();
    assertEquals(1, gate.topic(Topics.TELEMETRY_DECODED).size());
  }

  @Test
  void unknownDeviceGetsNoLoginReply() throws Exception {
    gate.send(login("356307042441099"));
    gate.complete();
    assertNull(gate.reply());
    assertFalse(gate.channel.isActive());
    assertEquals(UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE, gate.undecoded(0).getReason());
  }

  /** Traccar-ийн бодит байршлын пакетууд: CRC зөв бүр бичлэг болно, буруу нь raw.undecoded. */
  @Test
  void traccarLocationVectors() throws Exception {
    gate.sink.autoComplete = true;
    int decoded = 0;
    int crcRejected = 0;
    int parseErrors = 0;
    for (byte[] location : locationVectors()) {
      gate.newChannel();
      loggedIn();
      int before = gate.topic(Topics.TELEMETRY_DECODED).size();
      int undecodedBefore = gate.topic(Topics.RAW_UNDECODED).size();
      gate.send(location);
      if (gate.topic(Topics.RAW_UNDECODED).size() > undecodedBefore) {
        if (gate.undecoded(undecodedBefore).getReason()
            == UndecodedReason.UNDECODED_REASON_CRC_MISMATCH) {
          crcRejected++;
        } else {
          parseErrors++; // Traccar өөрөө задалж чаддаггүй (өргөрөг хүрээнээс гадуур г.м.)
        }
      } else if (gate.topic(Topics.TELEMETRY_DECODED).size() > before) {
        decoded++;
      }
    }
    assertTrue(decoded >= 5, "decode хийсэн: " + decoded);
    assertTrue(crcRejected <= 1, "CRC-ээр татгалзсан: " + crcRejected);
    assertTrue(parseErrors <= 1, "decode алдаа: " + parseErrors);
  }
}
