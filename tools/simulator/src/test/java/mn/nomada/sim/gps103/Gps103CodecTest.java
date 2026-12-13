package mn.nomada.sim.gps103;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.Unpooled;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Objects;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.MalformedPacketException;
import mn.nomada.sim.proto.Protocol;
import org.junit.jupiter.api.Test;

class Gps103CodecTest {
  private static final Fix FIX =
      new Fix(1_765_000_000_000L, 47.9186, 106.9176, 1350, 271, 62, 11, true, 13_800, 98_765, 4);

  /** Төгсгөлийн {@code ;}-гүй (sink-ийн адил — {@code ;} нь мессежийн хил). */
  static List<String> vectors() throws IOException {
    try (InputStream in =
            Objects.requireNonNull(
                Gps103CodecTest.class.getResourceAsStream("/gps103/traccar-vectors.txt"));
        BufferedReader reader =
            new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
      return reader
          .lines()
          .filter(l -> l.startsWith("imei:"))
          .map(l -> l.endsWith(";") ? l.substring(0, l.length() - 1) : l)
          .toList();
    }
  }

  /**
   * Бодит төхөөрөмжийн стандарт мөр задарч, буцаан кодлоход байт бүрээр таарна. Огноо нь {@code
   * 13/02/27 23:40} хэлбэртэй, цаг нь секундгүй, E/W-гүй мөрийг татгалзана.
   */
  @Test
  void realStandardMessagesRoundTrip() throws IOException {
    int accepted = 0;
    for (String line : vectors()) {
      Gps103Codec.Location l;
      try {
        l = Gps103Codec.parse(line);
      } catch (MalformedPacketException e) {
        continue;
      }
      accepted++;
      assertEquals(line, l.format());
    }
    assertEquals(31, accepted);
  }

  /** Traccar-ийн тестийн хүлээгдэж буй байрлал: 54.72306, 25.21512. */
  @Test
  void coordinatesMatchTraccar() {
    Gps103Codec.Location l =
        Gps103Codec.parse(
            "imei:359710045559474,tracker,151030080103,,F,000101.000,A,5443.3834,N,02512.9071,E,0.00,0");
    assertEquals(54.72306, l.latitudeDegrees(), 1e-5);
    assertEquals(25.21512, l.longitudeDegrees(), 1e-5);
  }

  @Test
  void encodesLoginAndLocation() {
    assertEquals("##,imei:123456789012345,A;", Gps103Codec.login("123456789012345"));
    String m = Gps103Codec.Location.of(FIX, "123456789012345").format();
    assertEquals(
        "imei:123456789012345,tracker,251206054640,,F,054640.000,A,4755.1160,N,10655.0560,E,"
            + "33.48,271.00,1350,1,0,,,",
        m);
    Gps103Codec.Location l = Gps103Codec.parse(m);
    assertEquals(47.9186, l.latitudeDegrees(), 1e-6);
    assertEquals(106.9176, l.longitudeDegrees(), 1e-6);
  }

  @Test
  void corruptedMessageIsRejected() {
    for (int s = 0; s < 50; s++) {
      Fix f =
          new Fix(
              1_765_000_000_000L + s * 7_777_000L,
              -(10 + s / 100.0),
              -(60 + s / 50.0),
              s * 13,
              s * 7,
              s,
              9,
              s % 2 == 0,
              12_000,
              0,
              3);
      ByteBuf b =
          Unpooled.copiedBuffer(
              Gps103Codec.Location.of(f, "359710045559474").format(), StandardCharsets.US_ASCII);
      Protocol.corruptFirstDigitAfterMiddle(b);
      String bad = b.toString(StandardCharsets.US_ASCII);
      assertThrows(MalformedPacketException.class, () -> Gps103Codec.parse(bad), bad);
    }
  }

  @Test
  void rejectsCellOnlyAndOtherForms() {
    assertThrows(
        MalformedPacketException.class,
        () -> Gps103Codec.parse("imei:359710049075097,help me,,,L,,,113b,,558f,,,,,0,0,,,"));
    assertThrows(MalformedPacketException.class, () -> Gps103Codec.parse("##,imei:1,A"));
    assertTrue(Gps103Codec.LOAD.equals("LOAD") && Gps103Codec.ON.equals("ON"));
  }
}
