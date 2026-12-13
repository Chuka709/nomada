package mn.nomada.sim.h02;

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

class H02CodecTest {
  private static final Fix FIX =
      new Fix(1_765_000_000_000L, 47.9186, 106.9176, 1350, 271, 62, 11, true, 13_800, 98_765, 4);

  static List<String> vectors() throws IOException {
    try (InputStream in =
            Objects.requireNonNull(
                H02CodecTest.class.getResourceAsStream("/h02/traccar-vectors.txt"));
        BufferedReader reader =
            new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
      return reader.lines().filter(l -> l.startsWith("*")).toList();
    }
  }

  /**
   * Бодит төхөөрөмжийн стандарт V1 мөр (DDMM.MMMM, HHMMSS, DDMMYY, 8 hex төлөв) задарч, буцаан
   * кодлоход байт бүрээр таарна. Компакт/хасах тэмдэгтэй координат, хоосон талбартай, батарейн
   * талбартай хувилбарыг татгалзана — sink зөвхөн симуляторын бичдэг хэлбэрийг шалгадаг.
   */
  @Test
  void realStandardV1MessagesRoundTrip() throws IOException {
    int accepted = 0;
    for (String line : vectors()) {
      H02Codec.Location l;
      try {
        l = H02Codec.parse(line);
      } catch (MalformedPacketException e) {
        continue;
      }
      accepted++;
      assertEquals(line, l.format());
      assertTrue(Math.abs(l.latitudeDegrees()) <= 90 && Math.abs(l.longitudeDegrees()) <= 180);
    }
    assertEquals(19, accepted);
  }

  /** Traccar-ийн тестийн хүлээгдэж буй байрлал: 9.93978, -84.11178. */
  @Test
  void coordinatesMatchTraccar() {
    H02Codec.Location l =
        H02Codec.parse(
            "*HQ,4210051415,V1,164549,A,0956.3869,N,08406.7068,W,000.00,000,221215,FFFFFBFF,712,01,0,0,6#");
    assertEquals(9.93978, l.latitudeDegrees(), 1e-5);
    assertEquals(-84.11178, l.longitudeDegrees(), 1e-5);
    assertTrue(l.ignition());
  }

  @Test
  void encodesLocation() {
    // 2025-12-06T05:46:40Z; 62 км/ц = 33.48 зангилаа; асаалттай → 10-р бит 0.
    String m = H02Codec.Location.of(FIX, "123456789012345").format();
    assertEquals(
        "*HQ,123456789012345,V1,054640,A,4755.1160,N,10655.0560,E,33.48,271,061225,FFFFFBFF#", m);
    H02Codec.Location l = H02Codec.parse(m);
    assertEquals(47.9186, l.latitudeDegrees(), 1e-6);
    assertEquals(106.9176, l.longitudeDegrees(), 1e-6);
    assertTrue(l.ignition());
  }

  @Test
  void southWestAndIgnitionOff() {
    Fix f = new Fix(1_765_000_000_000L, -33.5, -70.25, 0, 0, 0, 5, false, 12_000, 0, 3);
    H02Codec.Location l = H02Codec.parse(H02Codec.Location.of(f, "1").format());
    assertEquals(-33.5, l.latitudeDegrees(), 1e-6);
    assertEquals(-70.25, l.longitudeDegrees(), 1e-6);
    assertTrue(!l.ignition());
  }

  @Test
  void corruptedMessageIsRejected() {
    for (int s = 0; s < 50; s++) {
      Fix f =
          new Fix(
              1_765_000_000_000L + s * 7_777_000L,
              47 + s / 100.0,
              106 + s / 50.0,
              1000,
              s * 7,
              s,
              9,
              s % 2 == 0,
              12_000,
              0,
              3);
      ByteBuf b =
          Unpooled.copiedBuffer(
              H02Codec.Location.of(f, "865205035331981").format(), StandardCharsets.US_ASCII);
      Protocol.corruptFirstDigitAfterMiddle(b);
      String bad = b.toString(StandardCharsets.US_ASCII);
      assertThrows(MalformedPacketException.class, () -> H02Codec.parse(bad), bad);
    }
  }

  @Test
  void rejectsNonV1AndBadFraming() {
    assertEquals("HTBT", H02Codec.type("*HQ,135790246811220,HTBT,100#"));
    assertThrows(
        MalformedPacketException.class, () -> H02Codec.parse("*HQ,135790246811220,HTBT,100#"));
    assertThrows(MalformedPacketException.class, () -> H02Codec.type("HQ,1,V1#"));
    assertThrows(MalformedPacketException.class, () -> H02Codec.type("*HQ,1,V1"));
  }
}
