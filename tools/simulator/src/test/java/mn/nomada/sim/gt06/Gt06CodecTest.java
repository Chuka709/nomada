package mn.nomada.sim.gt06;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.ByteBufUtil;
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
import org.junit.jupiter.api.Test;

class Gt06CodecTest {

  /** Traccar-ийн бодит GT06 пакет (Apache 2.0) — src/test/resources/gt06/. */
  static List<String> vectors() throws IOException {
    try (InputStream in =
            Objects.requireNonNull(
                Gt06CodecTest.class.getResourceAsStream("/gt06/traccar-vectors.txt"));
        BufferedReader reader =
            new BufferedReader(new InputStreamReader(in, StandardCharsets.US_ASCII))) {
      return reader.lines().filter(l -> !l.isBlank() && !l.startsWith("#")).toList();
    }
  }

  private static ByteBuf buf(String hex) {
    return Unpooled.wrappedBuffer(ByteBufUtil.decodeHexDump(hex));
  }

  @Test
  void crcItuMatchesCatalogueCheckValue() {
    // CRC-16/X-25 каталогийн шалгах утга: "123456789" → 0x906E.
    ByteBuf b = Unpooled.copiedBuffer("123456789", StandardCharsets.US_ASCII);
    assertEquals(0x906E, Gt06Codec.crcItu(b, 0, b.readableBytes()));
  }

  /** Бодит 0x12 пакетыг задлаад дахин кодлоход байт бүр ижил — encoder-ийн гол баталгаа. */
  @Test
  void reencodesRealLocationPacketsByteForByte() throws IOException {
    int checked = 0;
    for (String hex : vectors()) {
      if (!hex.startsWith("78781f12")) {
        continue; // 0x12-ийн стандарт 26 байт агуулгатай хэлбэр
      }
      Gt06Location l;
      try {
        l = Gt06Codec.readLocation(Gt06Codec.readFrame(buf(hex)));
      } catch (MalformedPacketException e) {
        continue;
      }
      ByteBuf out = Unpooled.buffer();
      Gt06Codec.writeLocation(out, l);
      assertEquals(hex, ByteBufUtil.hexDump(out));
      checked++;
    }
    // Traccar-ийн тестэд стандарт 26 байт агуулгатай, CRC зөв 0x12 пакет яг 3 байна.
    assertEquals(3, checked, "шалгасан бодит 0x12 пакет");
  }

  @Test
  void reencodesRealLoginPackets() throws IOException {
    int checked = 0;
    for (String hex : vectors()) {
      if (!hex.startsWith("78780d01")) {
        continue; // 8 байт IMEI-тэй стандарт нэвтрэлт
      }
      Gt06Codec.Frame f;
      try {
        f = Gt06Codec.readFrame(buf(hex));
      } catch (MalformedPacketException e) {
        continue;
      }
      String imei = Gt06Codec.readLoginImei(f);
      if (imei.length() != 15) {
        continue;
      }
      ByteBuf out = Unpooled.buffer();
      Gt06Codec.writeLogin(out, imei, f.serial());
      assertEquals(hex, ByteBufUtil.hexDump(out));
      checked++;
    }
    assertTrue(checked >= 2, "шалгасан бодит нэвтрэлт: " + checked);
  }

  @Test
  void rejectsBrokenFrames() {
    String good = "78780d01012345678901234500018cdd0d0a";
    Gt06Codec.readFrame(buf(good));
    assertThrows(
        MalformedPacketException.class,
        () -> Gt06Codec.readFrame(buf(good.replace("8cdd", "8cde"))));
    assertThrows(
        MalformedPacketException.class,
        () -> Gt06Codec.readFrame(buf(good.replace("0d0a", "0d0b"))));
    assertThrows(
        MalformedPacketException.class, () -> Gt06Codec.readFrame(buf("7979" + good.substring(4))));
    assertThrows(
        MalformedPacketException.class,
        () -> Gt06Codec.readFrame(buf(good.substring(0, good.length() - 2))));
  }

  @Test
  void convertsFixToLocation() {
    Fix f = new Fix(1_765_000_000_000L, 47.9186, -106.9176, 1350, 271, 300, 20, true, 0, 0, 0);
    Gt06Location l = Gt06Location.of(f, 99, 12, 34, 5);
    assertEquals(47.9186, l.latitudeDegrees(), 1e-5);
    assertEquals(-106.9176, l.longitudeDegrees(), 1e-5);
    assertEquals(271, l.course());
    assertEquals(255, l.speed()); // 1 байт
    assertEquals(0xCF, l.gpsInfo()); // дагуул 15-аар хязгаарлагдана
    assertEquals(428, l.mcc());
    // 2025-12-06T05:46:40Z
    assertEquals(
        List.of(25, 12, 6, 5, 46, 40),
        List.of(l.year(), l.month(), l.day(), l.hour(), l.minute(), l.second()));
    ByteBuf out = Unpooled.buffer();
    Gt06Codec.writeLocation(out, l);
    assertEquals(l, Gt06Codec.readLocation(Gt06Codec.readFrame(out)));
  }
}
