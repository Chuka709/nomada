package mn.nomada.gateway.pipeline;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import mn.nomada.gateway.Topics;
import mn.nomada.gateway.protocol.Gps103Spec;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.junit.jupiter.api.Test;

class Gps103GateTest {

  private final GateHarness gate = new GateHarness(new Gps103Spec());

  static String login(String imei) {
    return "##,imei:" + imei + ",A;";
  }

  static String location(String imei) {
    return "imei:"
        + imei
        + ",tracker,190205084503,,F,064459.000,A,4915.1221,N,01634.5655,E,3.91,83.95;";
  }

  private void loggedIn(String imei) {
    int sent = gate.sink.sent.size();
    gate.send(login(imei));
    assertEquals("LOAD", gate.replyText(), "нэвтрэлтийг Kafka-гүйгээр шууд зөвшөөрнө");
    assertEquals(sent, gate.sink.sent.size(), "нэвтрэлт Kafka-д бичигдэхгүй");
  }

  @Test
  void locationIsStoredWithoutReply() throws Exception {
    loggedIn(Teltonika.IMEI);
    gate.send(location(Teltonika.IMEI));
    assertFalse(gate.channel.config().isAutoRead());
    gate.complete();
    assertNull(gate.reply());
    assertEquals(1, gate.topic(Topics.RAW_PACKETS).size());
    TelemetryRecord record =
        TelemetryRecord.parseFrom(gate.topic(Topics.TELEMETRY_DECODED).get(0).value());
    assertEquals("gps103", record.getProtocol());
    assertTrue(record.hasPosition());
    assertTrue(gate.channel.config().isAutoRead());
  }

  @Test
  void heartbeatIsAnsweredAndNotStored() {
    loggedIn(Teltonika.IMEI);
    gate.send(Teltonika.IMEI + ";");
    assertEquals("ON", gate.replyText());
    assertTrue(gate.sink.sent.isEmpty());
    assertTrue(gate.channel.isActive());
  }

  @Test
  void lineBreaksAreNotStored() {
    loggedIn(Teltonika.IMEI);
    gate.send("\r\n");
    assertTrue(gate.sink.sent.isEmpty());
  }

  @Test
  void locationWithoutLoginIsStored() throws Exception {
    gate.send(
        location(Teltonika.IMEI)); // зарим төхөөрөмж LOAD-ын дараа дахин холбогдоход нэвтрэхгүй
    gate.complete();
    assertEquals(1, gate.topic(Topics.TELEMETRY_DECODED).size());
  }

  /**
   * Traccar LOAD-ыг IMEI шалгахаас өмнө бичдэг — gateway түүнийг (Teltonika-гийн татгалзсан хариу
   * шиг) илгээгээд холболтыг хаана; өгөгдөл хүлээж авахгүй.
   */
  @Test
  void unknownDeviceIsDisconnected() throws Exception {
    gate.send(login("356307042441099"));
    gate.complete();
    assertFalse(gate.channel.isActive());
    assertEquals(UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE, gate.undecoded(0).getReason());
  }

  /** Traccar-ийн бодит байршлын мессежүүд. */
  @Test
  void traccarVectors() throws Exception {
    gate.sink.autoComplete = true;
    int decoded = 0;
    int total = 0;
    StringBuilder failed = new StringBuilder();
    for (String line : GateHarness.vectorLines("gps103")) {
      String imei = line.substring("imei:".length(), line.indexOf(','));
      Teltonika.register(gate.registry, imei, true, 1);
      gate.newChannel();
      loggedIn(imei);
      int before = gate.topic(Topics.TELEMETRY_DECODED).size();
      int undecodedBefore = gate.topic(Topics.RAW_UNDECODED).size();
      // Traccar-ийн тест мөрүүд тусгаарлагчгүй (frame decoder-ийг алгасдаг) — төхөөрөмжийнх шиг
      // ';'.
      gate.send(line.endsWith(";") ? line : line + ";");
      total++;
      if (gate.topic(Topics.TELEMETRY_DECODED).size() > before) {
        decoded++;
      } else {
        failed.append('\n').append(line);
        if (gate.topic(Topics.RAW_UNDECODED).size() > undecodedBefore) {
          failed.append(" → ").append(gate.undecoded(undecodedBefore).getDetail());
        }
      }
    }
    assertTrue(decoded >= total - 2, "decode хийсэн " + decoded + "/" + total + failed);
  }
}
