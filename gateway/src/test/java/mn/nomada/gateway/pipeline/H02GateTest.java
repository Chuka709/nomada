package mn.nomada.gateway.pipeline;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.protocol.H02Spec;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.junit.jupiter.api.Test;

class H02GateTest {

  private final GateHarness gate = new GateHarness(new H02Spec());

  static String location(String id) {
    return "*HQ," + id + ",V1,104000,A,2235.1777,N,11357.8913,E,000.27,235,130721,FFFFFBFF#";
  }

  @Test
  void locationIsStoredWithoutLoginAndReplyWaitsForKafka() throws Exception {
    gate.send(location(Teltonika.IMEI));
    assertFalse(gate.channel.config().isAutoRead(), "Kafka баталгаажтал уншихгүй");
    assertNull(gate.reply(), "Traccar V1-д «V4,V1» хариу бичдэг ч Kafka-гийн өмнө явахгүй");
    gate.complete();
    String reply = gate.replyText();
    assertNotNull(reply);
    assertTrue(reply.startsWith("*HQ," + Teltonika.IMEI + ",V4,V1,"), reply);
    assertEquals(1, gate.topic(Topics.RAW_PACKETS).size(), "анхны фрейм нэвтрэлт биш — хаяхгүй");
    TelemetryRecord record =
        TelemetryRecord.parseFrom(gate.topic(Topics.TELEMETRY_DECODED).get(0).value());
    assertEquals("h02", record.getProtocol());
    assertTrue(record.hasPosition());
    assertTrue(gate.channel.isActive());
    assertTrue(gate.channel.config().isAutoRead());
  }

  @Test
  void heartbeatReplyWaitsForKafka() throws Exception {
    gate.send(location(Teltonika.IMEI));
    gate.complete();
    assertNotNull(gate.reply()); // V1-ийн хариу
    gate.send("*HQ," + Teltonika.IMEI + ",HTBT,100#");
    assertNull(gate.reply(), "heartbeat-ийн хариу Kafka-гийн дараа");
    gate.complete();
    assertEquals("*HQ," + Teltonika.IMEI + ",HTBT#", gate.replyText());
  }

  @Test
  void unknownDeviceIsRejected() throws Exception {
    gate.send(location("1234567890"));
    gate.complete();
    assertFalse(gate.channel.isActive());
    assertEquals(UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE, gate.undecoded(0).getReason());
    assertTrue(gate.topic(Topics.TELEMETRY_DECODED).isEmpty());
  }

  /** Fix-гүй анхны мессеж: Traccar задлахгүй ч id бүртгэлтэй — raw хадгалагдаж, холболт үлдэнэ. */
  @Test
  void firstFrameWithoutFixKeepsConnection() throws Exception {
    gate.send("*HQ," + Teltonika.IMEI + ",V1,,V,,N,,E,0.00,0,,FFFFF7FF,f0,a,11a0,c0c6#");
    gate.complete();
    assertTrue(gate.channel.isActive());
    assertEquals(1, gate.topic(Topics.RAW_PACKETS).size());
    assertTrue(gate.topic(Topics.RAW_UNDECODED).isEmpty());
    gate.send(location(Teltonika.IMEI));
    gate.complete();
    assertEquals(1, gate.topic(Topics.TELEMETRY_DECODED).size());
  }

  /** Traccar-ийн бодит 45 байт хоёртын мессеж. */
  @Test
  void binaryLocation() throws Exception {
    Teltonika.register(gate.registry, "9180271180", true, 1);
    byte[] frame =
        java.util.HexFormat.of()
            .parseHex(
                "2491802711800850240512192350143206090249758e000001ffffbbff00bdf0900000000001d60161cc4b9a35");
    assertEquals("9180271180", new H02Spec().identifier(frame));
    gate.send(frame);
    gate.complete();
    assertEquals(1, gate.topic(Topics.TELEMETRY_DECODED).size());
    assertTrue(gate.channel.isActive());
  }

  @Test
  void unparsableFirstFrameIsNotDropped() throws Exception {
    gate.send(location(Teltonika.IMEI));
    gate.complete();
    gate.newChannel();
    gate.send("*HQ," + Teltonika.IMEI + ",V1,эвдэрсэн#");
    gate.complete();
    int stored = gate.topic(Topics.RAW_PACKETS).size() + gate.topic(Topics.RAW_UNDECODED).size();
    assertEquals(2, stored, "бичлэггүй анхны фреймийн raw ч Kafka-д очно (дүрэм №2)");
  }

  @Test
  void structureIsChecked() {
    H02Spec spec = new H02Spec();
    assertNotNull(spec.checkIntegrity(gate.channel, "$0123".getBytes(StandardCharsets.US_ASCII)));
    assertNotNull(
        spec.checkIntegrity(gate.channel, "*HQ,1,V1".getBytes(StandardCharsets.US_ASCII)));
    assertNull(
        spec.checkIntegrity(gate.channel, location("1").getBytes(StandardCharsets.US_ASCII)));
  }

  /** Traccar-ийн бодит V1 мессежүүд: бүртгэлтэй id бүрийн байршил telemetry-д очно. */
  @Test
  void traccarVectors() throws Exception {
    gate.sink.autoComplete = true;
    int decoded = 0;
    int total = 0;
    for (String line : GateHarness.vectorLines("h02")) {
      String id = line.split(",", -1)[1];
      if (id.isEmpty()) {
        continue;
      }
      Teltonika.register(gate.registry, id, true, 1);
      gate.newChannel();
      int before = gate.topic(Topics.TELEMETRY_DECODED).size();
      int sent = gate.sink.sent.size();
      gate.send(line);
      total++;
      if (gate.topic(Topics.TELEMETRY_DECODED).size() > before) {
        decoded++;
      }
      // Задарсан эсэхээс үл хамааран түүхий мессеж Kafka-д очно (дүрэм №2), холболт үлдэнэ.
      assertTrue(gate.sink.sent.size() > sent, line);
      assertTrue(gate.channel.isActive(), line);
    }
    assertTrue(decoded >= total - 2, "decode хийсэн " + decoded + "/" + total);
  }
}
