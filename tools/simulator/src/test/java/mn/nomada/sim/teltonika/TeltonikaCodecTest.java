package mn.nomada.sim.teltonika;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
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
import java.util.stream.Stream;
import mn.nomada.sim.proto.MalformedPacketException;
import mn.nomada.sim.teltonika.AvlRecord.IoValue;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

class TeltonikaCodecTest {

  /** Traccar-ийн бодит төхөөрөмжийн пакет (Apache 2.0) — src/test/resources/teltonika/. */
  static Stream<String> vectors() throws IOException {
    try (InputStream in =
            Objects.requireNonNull(
                TeltonikaCodecTest.class.getResourceAsStream(
                    "/teltonika/traccar-tcp-vectors.txt"));
        BufferedReader reader =
            new BufferedReader(new InputStreamReader(in, StandardCharsets.US_ASCII))) {
      return reader.lines().filter(l -> !l.isBlank() && !l.startsWith("#")).toList().stream();
    }
  }

  private static boolean structurallyValid(String hex) {
    ByteBuf buf = Unpooled.wrappedBuffer(ByteBufUtil.decodeHexDump(hex));
    try {
      TeltonikaCodec.readAvl(buf);
      return true;
    } catch (MalformedPacketException e) {
      return false;
    }
  }

  @Test
  void vectorsCoverBothCodecs() throws IOException {
    List<String> valid = vectors().filter(TeltonikaCodecTest::structurallyValid).toList();
    long codec8 = valid.stream().filter(h -> h.startsWith("08", 16)).count();
    long codec8e = valid.stream().filter(h -> h.startsWith("8e", 16)).count();
    assertTrue(codec8 >= 10, "Codec 8 жишээ: " + codec8);
    assertTrue(codec8e >= 10, "Codec 8E жишээ: " + codec8e);
  }

  /** Бодит пакетыг задлаад буцааж кодлоход байт бүр ижил гарах ёстой — encoder-ийн гол баталгаа. */
  @ParameterizedTest
  @MethodSource("vectors")
  void reencodesRealDevicePacketsByteForByte(String hex) {
    if (!structurallyValid(hex)) {
      return; // Traccar-ийн зориуд эвдэрсэн жишээ (урт/CRC буруу) — доорх тестэд.
    }
    TeltonikaCodec.Packet packet =
        TeltonikaCodec.readAvl(Unpooled.wrappedBuffer(ByteBufUtil.decodeHexDump(hex)));
    ByteBuf out = Unpooled.buffer();
    TeltonikaCodec.writeAvl(out, packet.codec(), packet.records());
    assertEquals(hex, ByteBufUtil.hexDump(out));
  }

  @Test
  void exactlyTheKnownBrokenVectorsAreRejected() throws IOException {
    // Traccar 4 пакетыг зориуд эвдэрсэн (урт 0, тасархай, CRC буруу) хэлбэрээр тестэлдэг, мөн 2
    // пакет CRC зөв ч их бие нь стандарт Codec 8-ийн бүтцэд таарахгүй (11 бичлэг, N2 зөрүүтэй).
    // Бие даасан Python задлагчаар ч мөн 31/37 стандартад нийцсэн.
    List<String> all = vectors().toList();
    long valid = all.stream().filter(TeltonikaCodecTest::structurallyValid).count();
    assertEquals(37, all.size());
    assertEquals(31, valid);
  }

  @Test
  void rejectsCorruptedCrcAndLength() throws IOException {
    String hex = vectors().filter(TeltonikaCodecTest::structurallyValid).findFirst().orElseThrow();
    byte[] bytes = ByteBufUtil.decodeHexDump(hex);
    byte[] badCrc = bytes.clone();
    badCrc[badCrc.length - 1] ^= 0x01;
    assertThrows(
        MalformedPacketException.class,
        () -> TeltonikaCodec.readAvl(Unpooled.wrappedBuffer(badCrc)));
    byte[] badData = bytes.clone();
    badData[20] ^= 0x40; // timestamp-ийн байт — CRC таарахгүй болно
    assertThrows(
        MalformedPacketException.class,
        () -> TeltonikaCodec.readAvl(Unpooled.wrappedBuffer(badData)));
    byte[] truncated = java.util.Arrays.copyOf(bytes, bytes.length - 1);
    assertThrows(
        MalformedPacketException.class,
        () -> TeltonikaCodec.readAvl(Unpooled.wrappedBuffer(truncated)));
  }

  @Test
  void loginIsLengthPrefixedAscii() {
    ByteBuf out = Unpooled.buffer();
    TeltonikaCodec.writeLogin(out, "123456789012345");
    // Traccar-ийн тест дэх нэвтрэлтийн пакет.
    assertEquals("000f313233343536373839303132333435", ByteBufUtil.hexDump(out));
  }

  @Test
  void codec8RejectsVariableIoAndTooManyRecords() {
    AvlRecord nx =
        new AvlRecord(
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            1,
            List.of(),
            List.of(new AvlRecord.IoBytes(1, new byte[] {1})));
    assertThrows(
        IllegalArgumentException.class,
        () -> TeltonikaCodec.writeAvl(Unpooled.buffer(), TeltonikaCodec.CODEC_8, List.of(nx)));
    assertThrows(
        IllegalArgumentException.class,
        () -> TeltonikaCodec.writeAvl(Unpooled.buffer(), TeltonikaCodec.CODEC_8, List.of()));
    assertThrows(IllegalArgumentException.class, () -> new IoValue(3, 1, 1));
  }

  @Test
  void roundTripsBothCodecs() {
    AvlRecord r =
        new AvlRecord(
            1_765_000_000_000L,
            1,
            1_069_176_000,
            479_186_000,
            1350,
            271,
            11,
            62,
            0,
            3,
            List.of(new IoValue(1, 239, 1), new IoValue(2, 66, 13_800), new IoValue(4, 16, 98_765)),
            List.of());
    for (int codec : new int[] {TeltonikaCodec.CODEC_8, TeltonikaCodec.CODEC_8E}) {
      ByteBuf out = Unpooled.buffer();
      TeltonikaCodec.writeAvl(out, codec, List.of(r, r));
      TeltonikaCodec.Packet p = TeltonikaCodec.readAvl(out);
      assertEquals(codec, p.codec());
      assertEquals(List.of(r, r), p.records());
      assertFalse(out.readerIndex() > 0, "readAvl readerIndex-ийг хөдөлгөхгүй");
    }
  }
}
