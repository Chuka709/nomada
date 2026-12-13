package mn.nomada.sim.wialon;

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

class WialonCodecTest {
  private static final Fix FIX =
      new Fix(1_765_000_000_000L, 47.9186, 106.9176, 1350, 271, 62, 11, true, 13_800, 98_765, 4);

  static List<String> vectors() throws IOException {
    try (InputStream in =
            Objects.requireNonNull(
                WialonCodecTest.class.getResourceAsStream("/wialon/traccar-vectors.txt"));
        BufferedReader reader =
            new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
      return reader.lines().filter(l -> l.startsWith("#") && !l.startsWith("# ")).toList();
    }
  }

  /**
   * CRC-ийн тодорхойлолтыг бодит төхөөрөмжийн мөрөөр батална: 2.0-ийн CRC-тэй {@code #D#}/{@code
   * #B#} мөр бүр манай задлагчаар (CRC + 16 талбар) хүлээн авагдана.
   */
  @Test
  void acceptsRealDeviceMessagesWithCrc() throws IOException {
    int d = 0;
    int b = 0;
    for (String line : vectors()) {
      if (!line.startsWith("#D#") && !line.startsWith("#B#")) {
        continue;
      }
      WialonCodec.Message m;
      try {
        m = WialonCodec.parse(line);
      } catch (MalformedPacketException e) {
        continue; // 1.1 (CRC-гүй) эсвэл өөр хувилбарын мөр
      }
      if (m.type().equals("D")) {
        d++;
      } else {
        b++;
      }
    }
    // CRC-тэй стандарт #D# мөр 3 (нэг нь CRC-ийг "0x9b0" хэлбэрээр бичсэн — 2.0-ийн хэлбэр биш).
    assertEquals(3, d, "бодит #D#");
    assertTrue(b >= 1, "бодит #B#: " + b);
  }

  @Test
  void crcMatchesRealDeviceLine() {
    String body =
        "220323;114150;2234.80479;N;11354.87786;E;0;NA;59;11;NA;NA;NA;;NA;"
            + "d_battr:1:94,d_csq:1:21,di_light:1:1;";
    assertEquals(0xE7C9, WialonCodec.crc16(body));
  }

  @Test
  void encodesDataLine() {
    // 2025-12-06T05:46:40Z, 47.9186° = 47°55.1160', 106.9176° = 106°55.0560'
    String line = WialonCodec.data(FIX);
    assertTrue(
        line.startsWith(
            "#D#061225;054640;4755.1160;N;10655.0560;E;62;271;1350;11;0.9;NA;NA;;NA;"
                + "pwr_ext:2:13.80,ign:1:1,odo:1:98765,gsm:1:4;"),
        line);
    assertTrue(line.endsWith("\r\n"));
    WialonCodec.Message m = WialonCodec.parse(line.strip());
    assertEquals("D", m.type());
    assertEquals(16, m.records().get(0).length);
  }

  @Test
  void encodesBlackBoxAndLogin() {
    WialonCodec.Message m = WialonCodec.parse(WialonCodec.blackBox(List.of(FIX, FIX)).strip());
    assertEquals("B", m.type());
    assertEquals(2, m.records().size());
    WialonCodec.Message l = WialonCodec.parse(WialonCodec.login("001000000000007", "NA").strip());
    assertEquals("001000000000007", l.records().get(0)[1]);
  }

  @Test
  void southWestAndRounding() {
    assertEquals("4759.9999", WialonCodec.degreesMinutes(47.999998, 2)); // 59.99988′
    assertEquals("4800.0000", WialonCodec.degreesMinutes(47.9999999, 2)); // 59.999994′ → 60′
    assertEquals("4800.0000", WialonCodec.degreesMinutes(47.99999999, 2));
    assertEquals("00030.0000", WialonCodec.degreesMinutes(0.5, 3));
    Fix sw = new Fix(0, -33.5, -70.25, 0, 0, 0, 0, false, 0, 0, 0);
    String line = WialonCodec.data(sw);
    assertTrue(line.contains(";3330.0000;S;07015.0000;W;"), line);
  }

  @Test
  void rejectsBadMessages() {
    String good = WialonCodec.data(FIX).strip();
    assertThrows(
        MalformedPacketException.class, () -> WialonCodec.parse(good.replace(";62;", ";63;")));
    assertThrows(MalformedPacketException.class, () -> WialonCodec.parse("#D#a;b;" + "1234"));
    assertThrows(MalformedPacketException.class, () -> WialonCodec.parse("#X#a;" + "0000"));
    assertThrows(MalformedPacketException.class, () -> WialonCodec.parse("D#a;0000"));
  }
}
