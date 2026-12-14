package mn.nomada.gateway.pipeline;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.protocol.MeitrackSpec;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.junit.jupiter.api.Test;

class MeitrackGateTest {

  private final MeitrackSpec spec = new MeitrackSpec();
  private final GateHarness gate = new GateHarness(spec);

  private static List<byte[]> vectors(String command) throws Exception {
    return GateHarness.vectorLines("meitrack").stream()
        .map(HexFormat.of()::parseHex)
        .filter(f -> command.equals(MeitrackSpec.command(f)))
        .toList();
  }

  private byte[] registered(byte[] frame) {
    Teltonika.register(gate.registry, Objects.requireNonNull(spec.identifier(frame)), true, 1);
    return frame;
  }

  /** {@code $$<flag><урт>,<body>*<checksum>\r\n} — урт ба checksum-ийг тооцно. */
  static byte[] frame(char flag, byte[] body) {
    int length = 1 + body.length + 5; // таслал + body + *XX\r\n
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    out.writeBytes(("$$" + flag + length + ",").getBytes(StandardCharsets.US_ASCII));
    out.writeBytes(body);
    out.write('*');
    int sum = 0;
    for (byte b : out.toByteArray()) {
      sum += b & 0xFF;
    }
    out.writeBytes(
        String.format(Locale.ROOT, "%02X\r\n", sum & 0xFF).getBytes(StandardCharsets.US_ASCII));
    return out.toByteArray();
  }

  static byte[] frame(char flag, String body) {
    return frame(flag, body.getBytes(StandardCharsets.US_ASCII));
  }

  @Test
  void blackboxCccAckOnlyAfterKafka() throws Exception {
    byte[] ccc = registered(vectors("CCC").get(0));
    gate.send(ccc);
    assertFalse(gate.channel.config().isAutoRead());
    assertNull(gate.reply(), "Traccar ACK бичсэн ч Kafka-гийн өмнө явахгүй");
    gate.complete();
    int records = gate.topic(Topics.TELEMETRY_DECODED).size();
    assertTrue(records > 0);
    assertEquals(
        MeitrackSpec.cccAck((char) ccc[2], Objects.requireNonNull(spec.identifier(ccc)), records),
        gate.replyText());
    assertEquals(1, gate.topic(Topics.RAW_PACKETS).size());
    assertTrue(gate.channel.config().isAutoRead());
  }

  /** Traccar текстэд ID нь {@code d+} — 15-аас богино ID-г ч таслал хүртэл уншина. */
  @Test
  void identifierReadsUpToComma() {
    assertEquals("123456789012", spec.identifier(frame('A', "123456789012,AAA,35,1.0")));
    assertEquals("356307042441013", spec.identifier(frame('A', "356307042441013,CCE,x")));
    assertNull(spec.identifier(frame('A', "35630704244101x,AAA,35")));
    assertNull(spec.identifier(frame('A', "1234567890123456,AAA,35")));
  }

  @Test
  void realtimeAaaHasNoReply() throws Exception {
    gate.send(registered(vectors("AAA").get(0)));
    gate.complete();
    assertNull(gate.reply());
    assertEquals(1, gate.topic(Topics.RAW_PACKETS).size());
    assertEquals(1, gate.topic(Topics.TELEMETRY_DECODED).size());
    assertTrue(gate.channel.isActive());
  }

  @Test
  void checksumMismatchIsRecordedAndCloses() throws Exception {
    byte[] aaa = registered(vectors("AAA").get(0)).clone();
    aaa[40] ^= 0x01;
    gate.send(aaa);
    gate.complete();
    assertNull(gate.reply());
    assertFalse(gate.channel.isActive());
    assertEquals(UndecodedReason.UNDECODED_REASON_CRC_MISMATCH, gate.undecoded(0).getReason());
    assertTrue(gate.topic(Topics.TELEMETRY_DECODED).isEmpty());
  }

  @Test
  void unknownDeviceIsRejected() throws Exception {
    gate.send(vectors("AAA").get(0)); // бүртгээгүй IMEI
    gate.complete();
    assertNull(gate.reply());
    assertFalse(gate.channel.isActive());
    assertEquals(UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE, gate.undecoded(0).getReason());
  }

  /** ADR-0009: CCE 5 бичлэг гэсэн ч өгөгдөлгүй → raw.undecoded, хариугүй, холболт үлдэнэ. */
  @Test
  void truncatedCceIsRecordedAndConnectionKept() throws Exception {
    ByteArrayOutputStream body = new ByteArrayOutputStream();
    body.writeBytes((Teltonika.IMEI + ",CCE,").getBytes(StandardCharsets.US_ASCII));
    body.writeBytes(new byte[] {0, 0, 0, 0, 5, 0}); // үлдсэн кэш, бичлэгийн тоо 5 (LE)
    gate.send(frame('A', body.toByteArray()));
    gate.complete();
    assertNull(gate.reply());
    assertEquals(UndecodedReason.UNDECODED_REASON_PARSE_ERROR, gate.undecoded(0).getReason());
    assertTrue(gate.channel.isActive());
  }

  /** Шат 0: зургийн мэдэгдэлд зураг хүсэхгүй; түүхий пакет хадгалагдана. */
  @Test
  void photoIsStoredButNotRequested() throws Exception {
    gate.send(frame('A', Teltonika.IMEI + ",D03,1,camera_picture.jpg"));
    gate.complete();
    assertNull(gate.reply(), "D00 хүсэлт явуулахгүй");
    assertEquals(1, gate.topic(Topics.RAW_PACKETS).size());
    assertTrue(gate.topic(Topics.RAW_UNDECODED).isEmpty());
    assertTrue(gate.channel.isActive());
  }

  /** Traccar-ийн бодит пакетууд: бүгд задарч, CCC-д л хариу өгнө. */
  @Test
  void traccarVectors() throws Exception {
    gate.sink.autoComplete = true;
    List<byte[]> vectors =
        GateHarness.vectorLines("meitrack").stream().map(HexFormat.of()::parseHex).toList();
    assertTrue(vectors.size() >= 30, "вектор: " + vectors.size());
    for (byte[] frame : vectors) {
      gate.newChannel();
      int before = gate.topic(Topics.TELEMETRY_DECODED).size();
      gate.send(registered(frame));
      String name = new String(frame, 0, 30, StandardCharsets.US_ASCII);
      String reply = gate.replyText();
      if ("CCC".equals(MeitrackSpec.command(frame))) {
        assertTrue(reply != null && reply.contains(",CCC,"), name);
      } else {
        assertNull(reply, name);
      }
      assertTrue(gate.topic(Topics.TELEMETRY_DECODED).size() > before, name);
      assertTrue(gate.channel.isActive(), name);
    }
    assertTrue(gate.topic(Topics.RAW_UNDECODED).isEmpty());
  }
}
