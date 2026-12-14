package mn.nomada.sim.meitrack;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.netty.buffer.ByteBufUtil;
import io.netty.buffer.Unpooled;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;
import java.util.Objects;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.MalformedPacketException;
import org.junit.jupiter.api.Test;

class MeitrackCodecTest {
  private static final Fix FIX =
      new Fix(1_765_000_000_000L, 47.9186, 106.9176, 1350, 271, 62, 11, true, 13_800, 98_765, 4);

  private static final String IMEI = "356307042441013";

  static List<byte[]> vectors() throws IOException {
    try (InputStream in =
            Objects.requireNonNull(
                MeitrackCodecTest.class.getResourceAsStream("/meitrack/traccar-vectors.txt"));
        BufferedReader reader =
            new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
      return reader
          .lines()
          .filter(l -> !l.isBlank() && !l.startsWith("#"))
          .map(ByteBufUtil::decodeHexDump)
          .toList();
    }
  }

  /** Бодит фрейм бүрийн урт (Traccar-ийн frame decoder-ийн дүрэм) ба checksum таарна. */
  @Test
  void lengthAndChecksumMatchEveryRealFrame() throws IOException {
    List<byte[]> vectors = vectors();
    assertTrue(vectors.size() >= 30);
    for (byte[] v : vectors) {
      assertEquals(v.length, MeitrackCodec.frameLength(Unpooled.wrappedBuffer(v)));
      MeitrackCodec.Frame f = MeitrackCodec.read(v);
      if (f.command().equals("AAA")) {
        MeitrackCodec.checkAaa(f);
      } else if (f.command().equals("CCC")) {
        assertTrue(MeitrackCodec.cccRecords(f) > 0);
      }
    }
  }

  @Test
  void aaaRoundTrip() {
    byte[] frame = MeitrackCodec.aaa('Q', IMEI, FIX);
    assertEquals(frame.length, MeitrackCodec.frameLength(Unpooled.wrappedBuffer(frame)));
    MeitrackCodec.Frame f = MeitrackCodec.read(frame);
    assertEquals("$$", f.prefix());
    assertEquals('Q', f.flag());
    assertEquals(IMEI, f.imei());
    assertEquals("AAA", f.command());
    MeitrackCodec.checkAaa(f);
    String text = new String(frame, StandardCharsets.US_ASCII);
    assertTrue(text.contains(",47.918600,106.917600,251206054640,A,11,4,62,271,"), text);
  }

  @Test
  void cccRoundTripAndAck() {
    List<Fix> fixes = Collections.nCopies(MeitrackProtocol.CCC_BATCH, FIX);
    byte[] frame = MeitrackCodec.ccc('B', IMEI, fixes);
    assertTrue(frame.length < MeitrackCodec.MAX_FRAME);
    MeitrackCodec.Frame f = MeitrackCodec.read(frame);
    assertEquals(MeitrackProtocol.CCC_BATCH, MeitrackCodec.cccRecords(f));
    // Хариу: Traccar-ийн формат (урт талбар нь 27 + тоо/10), checksum нь нийлбэр.
    String ack = MeitrackCodec.cccAck('B', IMEI, 40);
    assertTrue(ack.startsWith("@@B31," + IMEI + ",CCC,40*"), ack);
    MeitrackCodec.Frame a = MeitrackCodec.read(ack.getBytes(StandardCharsets.US_ASCII));
    assertEquals("@@", a.prefix());
    assertEquals(40, MeitrackCodec.cccAckCount(a));
  }

  /**
   * Traccar-ийн CCC хариуны уртын талбар n ≥ 20-д бодит уртаас их (40 → 31, бодитоор 28) — клиент
   * хариуг мөрөөр уншиж ACK-ийг хүлээн авна.
   */
  @Test
  void clientAcceptsTraccarAckWithInflatedLength() {
    var session = new MeitrackProtocol(true).newClientSession(IMEI);
    io.netty.buffer.ByteBuf out = Unpooled.buffer();
    session.writeData(out, Collections.nCopies(40, FIX));
    int[] acked = {0};
    boolean[] error = {false};
    var events =
        new mn.nomada.sim.proto.Protocol.Events() {
          @Override
          public void loginAccepted() {}

          @Override
          public void loginRejected() {}

          @Override
          public void acknowledged(int count) {
            acked[0] += count;
          }

          @Override
          public void protocolError() {
            error[0] = true;
          }
        };
    String ack = MeitrackCodec.cccAck('A', IMEI, 40);
    assertTrue(ack.startsWith("@@A31,"), ack);
    session.decode(Unpooled.copiedBuffer(ack, StandardCharsets.US_ASCII), events);
    assertEquals(40, acked[0]);
    assertTrue(!error[0]);
  }

  @Test
  void rejectsBadChecksum() {
    byte[] frame = MeitrackCodec.aaa('A', IMEI, FIX);
    frame[frame.length / 2] ^= 0x01;
    assertThrows(MalformedPacketException.class, () -> MeitrackCodec.read(frame));
  }
}
