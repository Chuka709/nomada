package mn.nomada.gateway.pipeline;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.protocol.FifotrackSpec;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.junit.jupiter.api.Test;

class FifotrackGateTest {

  private final FifotrackSpec spec = new FifotrackSpec();
  private final GateHarness gate = new GateHarness(spec);

  private static List<String> vectors(String command) throws Exception {
    return GateHarness.vectorLines("fifotrack").stream()
        .filter(l -> field(l, 3).equals(command))
        .toList();
  }

  private static String field(String message, int index) {
    return message.split(",", -1)[index];
  }

  private String registered(String message) {
    Teltonika.register(
        gate.registry,
        Objects.requireNonNull(spec.identifier(message.getBytes(StandardCharsets.US_ASCII))),
        true,
        1);
    return message;
  }

  /** {@code $$<урт>,<body>*<XOR>} + {@code \r\n}. */
  static String message(String body) {
    String head = "$$" + (body.length() + 1) + ",";
    String text = head + body;
    int xor = 0;
    for (byte b : text.getBytes(StandardCharsets.US_ASCII)) {
      xor ^= b & 0xFF;
    }
    return text + String.format(Locale.ROOT, "*%02X", xor);
  }

  private void sendLine(String message) {
    gate.send(message + "\r\n");
  }

  @Test
  void a03AckOnlyAfterKafka() throws Exception {
    String a03 = registered(vectors("A03").get(0));
    sendLine(a03);
    assertFalse(gate.channel.config().isAutoRead());
    assertNull(gate.reply(), "Traccar ACK бичсэн ч Kafka-гийн өмнө явахгүй");
    gate.complete();
    String reply = gate.replyText();
    String index = field(a03, 2);
    assertTrue(
        reply != null && reply.startsWith("##") && reply.contains("," + index + ",A03,"), reply);
    assertEquals(1, gate.topic(Topics.TELEMETRY_DECODED).size());
    assertTrue(gate.channel.config().isAutoRead());
  }

  @Test
  void a01HasNoReply() throws Exception {
    sendLine(registered(vectors("A01").get(0)));
    gate.complete();
    assertNull(gate.reply());
    assertEquals(1, gate.topic(Topics.RAW_PACKETS).size());
    assertEquals(1, gate.topic(Topics.TELEMETRY_DECODED).size());
    assertTrue(gate.channel.isActive());
  }

  @Test
  void checksumMismatchIsRecordedAndCloses() throws Exception {
    String a01 = registered(vectors("A01").get(0));
    sendLine(a01.replace(",A01,", ",A01,1"));
    gate.complete();
    assertNull(gate.reply());
    assertFalse(gate.channel.isActive());
    assertEquals(UndecodedReason.UNDECODED_REASON_CRC_MISMATCH, gate.undecoded(0).getReason());
  }

  @Test
  void unknownDeviceIsRejected() throws Exception {
    sendLine(vectors("A01").get(0)); // бүртгээгүй IMEI
    gate.complete();
    assertNull(gate.reply());
    assertFalse(gate.channel.isActive());
    assertEquals(UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE, gate.undecoded(0).getReason());
  }

  /**
   * Checksum зөв боловч Traccar задлахгүй A03 (холболтын анхны пакет, сесс үүсээгүй): raw хадгалж,
   * PARSE_ERROR тэмдэглээд төхөөрөмжийн хүлээж буй A03 хариуг өгнө — эс бөгөөс дахин дахин илгээнэ.
   */
  @Test
  void unparsableA03IsAcknowledged() throws Exception {
    sendLine(message(Teltonika.IMEI + ",7F,A03,,broken"));
    gate.complete();
    String reply = gate.replyText();
    assertTrue(reply != null && reply.contains(",7F,A03,"), String.valueOf(reply));
    assertEquals(1, gate.topic(Topics.RAW_PACKETS).size());
    assertEquals(UndecodedReason.UNDECODED_REASON_PARSE_ERROR, gate.undecoded(0).getReason());
    assertTrue(gate.channel.isActive());
  }

  /** Шат 0: зургийн мэдэгдэлд зураг хүсэхгүй; түүхий пакет хадгалагдана. */
  @Test
  void photoIsStoredButNotRequested() throws Exception {
    sendLine(
        message(
            Teltonika.IMEI + ",382,D05,190220085833,22.643210,114.018176,1,1,1,13152,23FFD339"));
    gate.complete();
    assertNull(gate.reply(), "D06 хүсэлт явуулахгүй");
    assertEquals(1, gate.topic(Topics.RAW_PACKETS).size());
    assertTrue(gate.topic(Topics.RAW_UNDECODED).isEmpty());
    assertTrue(gate.channel.isActive());
  }

  /** Traccar-ийн бодит пакетууд: бүгд задарч, A03-т л хариу өгнө. */
  @Test
  void traccarVectors() throws Exception {
    gate.sink.autoComplete = true;
    List<String> vectors = GateHarness.vectorLines("fifotrack");
    assertTrue(vectors.size() >= 10, "вектор: " + vectors.size());
    for (String message : vectors) {
      gate.newChannel();
      sendLine(registered(message));
      String reply = gate.replyText();
      if (field(message, 3).equals("A03")) {
        assertTrue(reply != null && reply.contains(",A03,"), message);
      } else {
        assertNull(reply, message);
      }
      assertTrue(gate.channel.isActive(), message);
    }
    assertEquals(vectors.size(), gate.topic(Topics.TELEMETRY_DECODED).size());
    assertTrue(gate.topic(Topics.RAW_UNDECODED).isEmpty());
  }
}
