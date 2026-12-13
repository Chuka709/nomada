package mn.nomada.gateway.pipeline;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Locale;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.protocol.WialonSpec;
import mn.nomada.schemas.telemetry.v1.RawPacket;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.junit.jupiter.api.Test;

class WialonGateTest {

  private static final String RECORD =
      "220323;114150;2234.80479;N;11354.87786;E;0;NA;59;11;NA;NA;NA;;NA;"
          + "d_battr:1:94,d_csq:1:21,di_light:1:1";

  private final GateHarness gate = new GateHarness(new WialonSpec());

  private static String crc(String body) {
    return String.format(Locale.ROOT, "%04X", WialonSpec.crc16Arc(body));
  }

  static String login(String imei) {
    String body = "2.0;" + imei + ";NA;";
    return "#L#" + body + crc(body) + "\r\n";
  }

  static String data(String record) {
    String body = record + ";";
    return "#D#" + body + crc(body) + "\r\n";
  }

  static String blackBox(String... records) {
    String body = String.join("|", records) + "|";
    return "#B#" + body + crc(body) + "\r\n";
  }

  private void loggedIn() {
    gate.send(login(Teltonika.IMEI));
    assertEquals("#AL#1\r\n", gate.replyText(), "нэвтрэлтийг Kafka-гүйгээр шууд зөвшөөрнө");
  }

  @Test
  void dataAckOnlyAfterKafka() throws Exception {
    loggedIn();
    String line = data(RECORD);
    gate.send(line);
    assertNull(gate.reply());
    gate.complete();
    assertEquals("#AD#1\r\n", gate.replyText());
    RawPacket raw = RawPacket.parseFrom(gate.topic(Topics.RAW_PACKETS).get(0).value());
    assertEquals(line.strip(), raw.getPayload().toStringUtf8(), "CRC-тэй эх мөр (CRLF-гүй)");
    TelemetryRecord record =
        TelemetryRecord.parseFrom(gate.topic(Topics.TELEMETRY_DECODED).get(0).value());
    assertEquals(22.5800798, record.getPosition().getLatitude(), 1e-6);
    assertEquals(
        94.0, record.getParamsOrThrow("d_battr").getDoubleValue(), 1e-9); // Traccar: тоо → double
  }

  @Test
  void blackBoxCountsRecordsNotCrc() throws Exception {
    loggedIn();
    gate.send(blackBox(RECORD, RECORD, RECORD));
    gate.complete();
    assertEquals("#AB#3\r\n", gate.replyText(), "Traccar CRC-г бичлэг гэж тоолохгүй");
    assertEquals(3, gate.topic(Topics.TELEMETRY_DECODED).size());
  }

  @Test
  void crcMismatchIsRecordedAndCloses() throws Exception {
    loggedIn();
    gate.send(data(RECORD).replace("11354", "11355"));
    gate.complete();
    assertNull(gate.reply());
    assertFalse(gate.channel.isActive());
    assertEquals(UndecodedReason.UNDECODED_REASON_CRC_MISMATCH, gate.undecoded(0).getReason());
  }

  @Test
  void version11WithoutCrcIsAccepted() throws Exception {
    gate.send("#L#" + Teltonika.IMEI + ";NA\r\n");
    assertEquals("#AL#1\r\n", gate.replyText());
    gate.send("#D#" + RECORD + "\r\n");
    gate.complete();
    assertEquals("#AD#1\r\n", gate.replyText());
    assertEquals(1, gate.topic(Topics.TELEMETRY_DECODED).size());
  }

  @Test
  void heartbeatIsAnsweredAndNotStored() {
    loggedIn();
    gate.send("#P#\r\n");
    assertEquals("#AP#\r\n", gate.replyText());
    assertTrue(gate.sink.sent.isEmpty());
  }

  @Test
  void unknownDeviceIsRejected() throws Exception {
    gate.send(login("356307042441099"));
    gate.complete();
    assertNull(gate.reply(), "Traccar бүртгэлгүй төхөөрөмжид хариу өгдөггүй");
    assertFalse(gate.channel.isActive());
    assertEquals(UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE, gate.undecoded(0).getReason());
  }

  /** Traccar-ийн 2.0 жишээ (#D#, #SD#, #B#): CRC зөв, бүгд decode хийгдэнэ. */
  @Test
  void traccarVersion2Vectors() throws Exception {
    gate.sink.autoComplete = true;
    int decoded = 0;
    for (String line : GateHarness.vectorLines("wialon")) {
      if (!line.matches("#(D|SD|B)#.*[;|](0x)?[0-9A-Fa-f]{3,4}")) {
        continue; // 1.1 (CRC-гүй)
      }
      gate.newChannel();
      loggedIn();
      gate.send(line + "\r\n");
      assertTrue(gate.topic(Topics.RAW_UNDECODED).isEmpty(), line);
      decoded++;
    }
    assertTrue(decoded >= 4, "2.0 жишээ: " + decoded);
  }
}
