package mn.nomada.sim.ruptela;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.ByteBufUtil;
import io.netty.buffer.Unpooled;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.MalformedPacketException;
import org.junit.jupiter.api.Test;

class RuptelaCodecTest {
  private static final Fix FIX =
      new Fix(1_765_000_000_000L, 47.9186, 106.9176, 1350, 271, 62, 11, true, 13_800, 98_765, 4);

  static List<byte[]> vectors() throws IOException {
    try (InputStream in =
            Objects.requireNonNull(
                RuptelaCodecTest.class.getResourceAsStream("/ruptela/traccar-vectors.txt"));
        BufferedReader reader =
            new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
      return reader
          .lines()
          .filter(l -> !l.isBlank() && !l.startsWith("#"))
          .map(ByteBufUtil::decodeHexDump)
          .toList();
    }
  }

  /** CRC-16/KERMIT, payload-ыг (урт талбарын дараах, CRC-ийн өмнөх) хамарна — бүх бодит фреймд. */
  @Test
  void crcMatchesEveryRealFrame() throws IOException {
    for (byte[] v : vectors()) {
      ByteBuf b = Unpooled.wrappedBuffer(v);
      int crc = RuptelaCodec.crc16(b, 2, v.length - 4);
      assertEquals(b.getUnsignedShort(v.length - 2), crc, ByteBufUtil.hexDump(v, 0, 12));
    }
  }

  /**
   * Бичлэгийн фрейм (команд 1, 68) бүтнээрээ задарч (урт, тоо, IO бүлэг — илүү/дутуу байтгүй),
   * буцаан кодлоход байт бүрээр таарна.
   */
  @Test
  void realRecordFramesRoundTrip() throws IOException {
    List<Integer> counts = new ArrayList<>();
    for (byte[] v : vectors()) {
      int command = v[10] & 0xFF;
      if (command != RuptelaCodec.RECORDS && command != RuptelaCodec.EXTENDED_RECORDS) {
        continue;
      }
      ByteBuf in = Unpooled.wrappedBuffer(v);
      assertEquals(v.length, RuptelaCodec.frameLength(in));
      RuptelaCodec.Packet p = RuptelaCodec.readPacket(in);
      counts.add(p.records().size());
      ByteBuf out = Unpooled.buffer();
      RuptelaCodec.writePacket(out, p);
      assertArrayEquals(v, ByteBufUtil.getBytes(out), ByteBufUtil.hexDump(v, 0, 12));
    }
    // Traccar-ийн тест: 29 ба 5 бичлэгтэй фрейм; 68-ийн 3, 4, 8 нь нэгтгэгдэх хэсгүүд.
    assertEquals(List.of(3, 29, 1, 4, 8, 1, 1, 2, 2, 5), counts);
  }

  /** Хамгийн том багц (IO-той бичлэг) Traccar-ийн 1024 байтын фреймд багтана. */
  @Test
  void fullBatchFitsTraccarFrameLimit() {
    Fix big =
        new Fix(
            1_765_000_000_000L,
            -89.9,
            -179.9,
            9999,
            359,
            250,
            30,
            true,
            65_535,
            4_000_000_000L,
            31);
    ByteBuf out = Unpooled.buffer();
    RuptelaCodec.writeRecords(
        out, "356307042441013", java.util.Collections.nCopies(RuptelaProtocol.MAX_BATCH, big));
    org.junit.jupiter.api.Assertions.assertTrue(
        out.readableBytes() <= RuptelaCodec.MAX_FRAME, "фрейм " + out.readableBytes());
  }

  @Test
  void serverAckIsTheTraccarResponse() {
    ByteBuf ack = Unpooled.buffer();
    RuptelaCodec.writeAck(ack, true);
    assertEquals("0002640113bc", ByteBufUtil.hexDump(ack));
  }

  @Test
  void encodesFixes() {
    Fix south = new Fix(1_765_000_001_000L, -33.5, -70.25, 0, 359, 0, 4, false, 12_000, 7, 2);
    ByteBuf out = Unpooled.buffer();
    RuptelaCodec.writeRecords(out, "356307042441013", List.of(FIX, south));
    RuptelaCodec.Packet p = RuptelaCodec.readPacket(out);
    assertEquals(356307042441013L, p.imei());
    assertEquals(RuptelaCodec.RECORDS, p.command());
    RuptelaCodec.Point r = p.records().get(0);
    assertEquals(1_765_000_000L, r.timestamp());
    assertEquals(47.9186, r.latitudeDegrees(), 1e-7);
    assertEquals(106.9176, r.longitudeDegrees(), 1e-7);
    assertEquals(13_500, r.altitude());
    assertEquals(27_100, r.angle());
    assertEquals(62, r.speed());
    assertEquals(
        List.of(new RuptelaCodec.Io(RuptelaCodec.IO_IGNITION, 1), new RuptelaCodec.Io(27, 4)),
        r.io().get(0));
    assertEquals(List.of(new RuptelaCodec.Io(RuptelaCodec.IO_ODOMETER, 98_765)), r.io().get(2));
    RuptelaCodec.Point s = p.records().get(1);
    assertEquals(-33.5, s.latitudeDegrees(), 1e-7);
    assertEquals(-70.25, s.longitudeDegrees(), 1e-7);
  }

  @Test
  void rejectsBadCrcAndTruncatedPayload() {
    ByteBuf out = Unpooled.buffer();
    RuptelaCodec.writeRecords(out, "356307042441013", List.of(FIX));
    byte[] bytes = ByteBufUtil.getBytes(out);
    bytes[bytes.length / 2] ^= 0x01;
    assertThrows(
        MalformedPacketException.class,
        () -> RuptelaCodec.readPacket(Unpooled.wrappedBuffer(bytes)));
    // Зөв CRC-тэй ч бичлэгийн тоо илүү — payload дутуу.
    ByteBuf lie = Unpooled.buffer();
    lie.writeShort(11);
    lie.writeLong(1);
    lie.writeByte(1).writeByte(0).writeByte(1);
    lie.writeShort(RuptelaCodec.crc16(lie, 2, 11));
    assertThrows(MalformedPacketException.class, () -> RuptelaCodec.readPacket(lie));
  }
}
