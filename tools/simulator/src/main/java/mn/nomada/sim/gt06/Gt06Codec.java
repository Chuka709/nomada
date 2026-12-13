package mn.nomada.sim.gt06;

import io.netty.buffer.ByteBuf;
import mn.nomada.sim.proto.MalformedPacketException;

/**
 * GT06 (Concox) богино пакет: {@code 78 78 | урт | протокол | агуулга | serial (2) | CRC-ITU (2) |
 * 0D 0A}. Урт нь протоколоос CRC хүртэл; CRC нь уртаас serial хүртэл.
 */
public final class Gt06Codec {
  public static final int LOGIN = 0x01;
  public static final int LOCATION = 0x12;
  public static final int HEARTBEAT = 0x13;

  /** Эхлэл (2) + урт (1) + төгсгөл (2). */
  public static final int FRAME_OVERHEAD = 5;

  private Gt06Codec() {}

  /** CRC-16/X-25 (CRC-ITU): poly 0x1021 reflected, init 0xFFFF, xorout 0xFFFF. */
  public static int crcItu(ByteBuf buf, int index, int length) {
    int crc = 0xFFFF;
    for (int i = index; i < index + length; i++) {
      crc ^= buf.getUnsignedByte(i);
      for (int bit = 0; bit < 8; bit++) {
        crc = (crc & 1) != 0 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
      }
    }
    return crc ^ 0xFFFF;
  }

  /** Агуулгыг {@code body}-д бичих функц. */
  @FunctionalInterface
  public interface Body {
    void write(ByteBuf out);
  }

  public static void writeFrame(ByteBuf out, int protocol, int serial, Body body) {
    out.writeShort(0x7878);
    int lengthIndex = out.writerIndex();
    out.writeByte(0);
    out.writeByte(protocol);
    body.write(out);
    out.writeShort(serial);
    int length = out.writerIndex() - lengthIndex - 1 + 2; // протокол … serial + CRC
    if (length > 0xFF) {
      throw new IllegalArgumentException("GT06 богино пакетын урт > 255");
    }
    out.setByte(lengthIndex, length);
    out.writeShort(crcItu(out, lengthIndex, out.writerIndex() - lengthIndex));
    out.writeShort(0x0D0A);
  }

  /** 15 оронтой IMEI-г «0»-ээр эхлүүлж 8 байт BCD болгоно. */
  public static void writeLogin(ByteBuf out, String imei, int serial) {
    if (imei.length() != 15 || !imei.chars().allMatch(Character::isDigit)) {
      throw new IllegalArgumentException("IMEI 15 орон: " + imei);
    }
    writeFrame(
        out,
        LOGIN,
        serial,
        b -> {
          String digits = "0" + imei;
          for (int i = 0; i < 16; i += 2) {
            b.writeByte(((digits.charAt(i) - '0') << 4) | (digits.charAt(i + 1) - '0'));
          }
        });
  }

  public static void writeLocation(ByteBuf out, Gt06Location l) {
    writeFrame(
        out,
        LOCATION,
        l.serial(),
        b -> {
          b.writeByte(l.year());
          b.writeByte(l.month());
          b.writeByte(l.day());
          b.writeByte(l.hour());
          b.writeByte(l.minute());
          b.writeByte(l.second());
          b.writeByte(l.gpsInfo());
          b.writeInt((int) l.latitude());
          b.writeInt((int) l.longitude());
          b.writeByte(l.speed());
          b.writeShort(l.courseStatus());
          b.writeShort(l.mcc());
          b.writeByte(l.mnc());
          b.writeShort(l.lac());
          b.writeMedium(l.cellId());
        });
  }

  /** Задалсан богино пакет; {@code content} нь протокол ба serial-ийн хоорондох хэсэг. */
  public record Frame(int protocol, ByteBuf content, int serial) {}

  /**
   * Бүтэн пакетыг ({@code frame}-ийн бүх уншигдах байт) шалгаж задална. {@code content} нь {@code
   * frame}-ийн slice.
   */
  public static Frame readFrame(ByteBuf frame) {
    int start = frame.readerIndex();
    int total = frame.readableBytes();
    if (total < FRAME_OVERHEAD + 5 || frame.getUnsignedShort(start) != 0x7878) {
      throw new MalformedPacketException("GT06 эхлэл 7878 биш эсвэл хэт богино");
    }
    int length = frame.getUnsignedByte(start + 2);
    if (length + FRAME_OVERHEAD != total) {
      throw new MalformedPacketException("GT06 урт таарахгүй: " + length + " / " + total);
    }
    if (frame.getUnsignedShort(start + total - 2) != 0x0D0A) {
      throw new MalformedPacketException("GT06 төгсгөл 0D0A биш");
    }
    int crcIndex = start + total - 4;
    int expected = crcItu(frame, start + 2, crcIndex - (start + 2));
    if (frame.getUnsignedShort(crcIndex) != expected) {
      throw new MalformedPacketException("GT06 CRC буруу");
    }
    int protocol = frame.getUnsignedByte(start + 3);
    int serial = frame.getUnsignedShort(crcIndex - 2);
    ByteBuf content = frame.slice(start + 4, crcIndex - 2 - (start + 4));
    return new Frame(protocol, content, serial);
  }

  public static Gt06Location readLocation(Frame f) {
    ByteBuf c = f.content().duplicate();
    if (f.protocol() != LOCATION || c.readableBytes() != 26) {
      throw new MalformedPacketException("GT06 0x12 байршлын агуулга 26 байт биш");
    }
    return new Gt06Location(
        c.readUnsignedByte(),
        c.readUnsignedByte(),
        c.readUnsignedByte(),
        c.readUnsignedByte(),
        c.readUnsignedByte(),
        c.readUnsignedByte(),
        c.readUnsignedByte(),
        c.readUnsignedInt(),
        c.readUnsignedInt(),
        c.readUnsignedByte(),
        c.readUnsignedShort(),
        c.readUnsignedShort(),
        c.readUnsignedByte(),
        c.readUnsignedShort(),
        c.readUnsignedMedium(),
        f.serial());
  }

  public static String readLoginImei(Frame f) {
    if (f.protocol() != LOGIN || f.content().readableBytes() < 8) {
      throw new MalformedPacketException("GT06 нэвтрэлт биш");
    }
    StringBuilder sb = new StringBuilder(16);
    for (int i = 0; i < 8; i++) {
      int b = f.content().getUnsignedByte(f.content().readerIndex() + i);
      sb.append(b >> 4).append(b & 0x0F);
    }
    return sb.charAt(0) == '0' ? sb.substring(1) : sb.toString();
  }
}
