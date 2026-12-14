package mn.nomada.sim.fifotrack;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Objects;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.MalformedPacketException;
import org.junit.jupiter.api.Test;

class FifotrackCodecTest {
  private static final Fix FIX =
      new Fix(1_765_000_000_000L, 47.9186, 106.9176, 1350, 271, 62, 11, true, 13_800, 98_765, 4);

  private static final String IMEI = "356307042441013";

  static List<String> vectors() throws IOException {
    try (InputStream in =
            Objects.requireNonNull(
                FifotrackCodecTest.class.getResourceAsStream("/fifotrack/traccar-vectors.txt"));
        BufferedReader reader =
            new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
      return reader.lines().filter(l -> !l.isBlank() && !l.startsWith("#")).toList();
    }
  }

  /** Бодит мессеж бүрийн урт ба XOR checksum таарна; A01/A03 (GPS) талбар шалгалтыг давна. */
  @Test
  void lengthAndChecksumMatchEveryRealMessage() throws IOException {
    List<String> vectors = vectors();
    assertTrue(vectors.size() >= 10);
    for (String v : vectors) {
      FifotrackCodec.Message m = FifotrackCodec.read(v);
      if (m.command().equals("A01")) {
        FifotrackCodec.checkA01(m);
      } else if (m.command().equals("A03") && m.fields()[10].equals("0")) {
        FifotrackCodec.checkA03(m);
      }
    }
  }

  @Test
  void a01RoundTrip() {
    String message = FifotrackCodec.a01(IMEI, 0x2A, FIX);
    assertTrue(message.endsWith("\r\n"));
    FifotrackCodec.Message m = FifotrackCodec.read(message.strip());
    assertEquals(IMEI, m.imei());
    assertEquals("2A", m.index());
    assertEquals("A01", m.command());
    FifotrackCodec.checkA01(m);
    assertTrue(message.contains(",251206054640,A,47.918600,106.917600,62,271,1350,98765,"));
  }

  @Test
  void a03RoundTripAndAck() {
    FifotrackCodec.Message m = FifotrackCodec.read(FifotrackCodec.a03(IMEI, 7, FIX).strip());
    FifotrackCodec.checkA03(m);
    String ack = FifotrackCodec.a03Ack(IMEI, m.index(), 1_765_000_000_000L);
    assertEquals("##35," + IMEI + ",7,A03,251206054640*", ack.substring(0, ack.length() - 4));
    FifotrackCodec.Message a = FifotrackCodec.readResponse(ack.strip());
    assertEquals("7", a.index());
    assertEquals("A03", a.command());
  }

  @Test
  void rejectsBadChecksumAndLength() {
    String message = FifotrackCodec.a01(IMEI, 1, FIX).strip();
    assertThrows(
        MalformedPacketException.class,
        () -> FifotrackCodec.read(message.replace(",A01,", ",A01,1")));
    String wrongLength = "$$9" + message.substring(message.indexOf(','));
    assertThrows(MalformedPacketException.class, () -> FifotrackCodec.read(wrongLength));
  }
}
