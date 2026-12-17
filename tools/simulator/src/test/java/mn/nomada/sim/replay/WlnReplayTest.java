package mn.nomada.sim.replay;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import mn.nomada.sim.proto.Protocols;
import mn.nomada.sim.sink.SinkServer;
import mn.nomada.sim.wialon.WialonCodec;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

// Хиймэл мөрүүд (Wialon-ы .wln экспортын хэлбэр) — бодит машины өгөгдөл биш.
class WlnReplayTest {
  private static final String TELTONIKA =
      "REG;1765000000;106.9176;47.9186;62;271;ALT:1350.0,hdop:0.7,pwr_ext:28.34;"
          + "SATS:16,io_239:1,io_66:28340;;gsm:4,io_16:233672647;;";
  private static final String TRACKER =
      "REG;1765000030;91.632;47.993115;0;0;ALT:0.0,fuel_level:0.0;"
          + "SATS:255,ign:0,door:0;command:\"tracker\";;;";

  @Test
  void convertsFieldsAndKeepsEveryParameter() {
    WlnRecord r = WlnRecord.parse(TELTONIKA);
    assertNotNull(r);
    assertEquals(1_765_000_000_000L, r.timeMs());
    String[] f = r.ipsRecord().split(";", -1);
    assertEquals(WialonCodec.RECORD_FIELDS, f.length);
    assertArrayEquals(
        new String[] {"061225", "054640", "4755.1160", "N", "10655.0560", "E", "62", "271"},
        java.util.Arrays.copyOf(f, 8));
    assertEquals("1350.0", f[8]);
    assertEquals("16", f[9]);
    assertEquals("0.7", f[10]);
    // io_239 (Teltonika-гийн асаалт) → нийтлэг `ign` нэмэгдэнэ.
    assertEquals(
        "pwr_ext:2:28.34,io_239:1:1,io_66:1:28340,gsm:1:4,io_16:1:233672647,ign:1:1", f[15]);
  }

  @Test
  void stripsQuotesFromTextParameters() {
    WlnRecord r = WlnRecord.parse(TRACKER);
    assertNotNull(r);
    String[] f = r.ipsRecord().split(";", -1);
    assertEquals("255", f[9]);
    assertEquals("NA", f[10]);
    assertEquals("fuel_level:2:0.0,ign:1:0,door:1:0,command:3:tracker", f[15]);
  }

  @Test
  void zeroPositionIsSentAsInvalid() {
    WlnRecord r = WlnRecord.parse("REG;1765000000;0;0;0;0;ALT:0.0;SATS:12,ign:1;;;");
    assertNotNull(r);
    assertEquals("0", r.ipsRecord().split(";", -1)[9]);
  }

  @Test
  void rejectsBrokenLines() {
    assertNull(WlnRecord.parse("REG;x;1;2;3;4"));
    assertNull(WlnRecord.parse("REG;1765000000;200;47;0;0;"));
    assertNull(WlnRecord.parse("SD;1765000000;106;47;0;0"));
  }

  @Test
  void selectsTimeRangeInOrder() {
    int[] skipped = {0};
    List<WlnRecord> r =
        WlnReplay.select(
            List.of(TRACKER, "junk", TELTONIKA, ""),
            Instant.ofEpochSecond(1_765_000_000L),
            Instant.ofEpochSecond(1_765_000_031L),
            skipped);
    assertEquals(1, skipped[0]);
    assertEquals(2, r.size());
    assertEquals(1_765_000_000_000L, r.get(0).timeMs());
  }

  @Test
  @Timeout(30)
  void replaysThroughWialonIpsAndEveryRecordIsAcknowledged() throws Exception {
    try (SinkServer sink = new SinkServer("127.0.0.1", 0, Protocols.byName("wialon"))) {
      int port = sink.start();
      PrintStream quiet =
          new PrintStream(new ByteArrayOutputStream(), true, StandardCharsets.UTF_8);
      WlnReplay.Result result =
          new WlnReplay(
                  "127.0.0.1",
                  port,
                  "000000000000017",
                  "NA",
                  1,
                  0,
                  null,
                  null,
                  Duration.ofSeconds(5),
                  quiet)
              .run(List.of(TELTONIKA, TRACKER, "broken"));
      assertEquals(1, result.skipped());
      assertEquals(2, result.sent());
      assertEquals(2, result.acked());
      assertEquals(2, result.batches());
      assertEquals(0, sink.stats().malformed());
    }
  }
}
