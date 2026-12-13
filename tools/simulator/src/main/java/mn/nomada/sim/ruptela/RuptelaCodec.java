package mn.nomada.sim.ruptela;

import io.netty.buffer.ByteBuf;
import java.util.ArrayList;
import java.util.List;
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.MalformedPacketException;

/**
 * Ruptela (FM-Eco4, FM-Pro4 …) хоёртын протокол, big-endian. Фрейм: {@code урт u16} (payload-ын
 * байт), payload, CRC-16/KERMIT (payload-ыг хамарна). Payload: IMEI u64, команд u8, үлдсэн бичлэг
 * u8, тоо u8, бичлэгүүд. Нэвтрэлт байхгүй — IMEI пакет бүрд. Сервер бичлэгийн пакет бүрд {@code 00
 * 02 64 01 13 BC} (команд 100, 1 = хүлээн авлаа) гэж хариулна.
 *
 * <p>Команд 1 (бичлэг): IO id u8, үйл явдал u8. Команд 68 (өргөтгөсөн): бичлэгийн өргөтгөл u8
 * нэмэгдэж, IO id ба үйл явдал u16 болно.
 */
public final class RuptelaCodec {
  private RuptelaCodec() {}

  public static final int RECORDS = 1;

  public static final int EXTENDED_RECORDS = 68;

  public static final int ACK = 100;

  /** урт u16 + CRC u16. */
  public static final int FRAME_OVERHEAD = 4;

  /**
   * Фреймийн дээд урт (урт ба CRC-тэй): Traccar-ийн {@code BaseProtocol.MAX_FRAME_LENGTH}. Үүнээс
   * урт фреймийг gateway {@code TooLongFrameException}-ээр хаядаг тул sink ч татгалзана.
   */
  public static final int MAX_FRAME = 1024;

  /** IO id: асаалт (DIN), GSM дохио, тэжээлийн хүчдэл (мВ), одометр (м). */
  static final int IO_IGNITION = 5;

  static final int IO_GSM = 27;

  static final int IO_POWER_MV = 29;

  static final int IO_ODOMETER = 65;

  /** IO элемент: id ба утга (утгын хэмжээг бүлэг нь заана). */
  public record Io(int id, long value) {}

  /**
   * Нэг бичлэг. {@code recordExtension} — зөвхөн команд 68 (бусад үед -1). {@code io}: 1, 2, 4, 8
   * байтын дөрвөн бүлэг.
   */
  public record Point(
      long timestamp,
      int timestampExtension,
      int recordExtension,
      int priority,
      int lon,
      int lat,
      int altitude,
      int angle,
      int satellites,
      int speed,
      int hdop,
      int event,
      List<List<Io>> io) {

    public Point {
      io = io.stream().map(List::copyOf).toList();
      if (io.size() != 4) {
        throw new IllegalArgumentException("IO бүлэг 4 байх ёстой");
      }
    }

    static Point of(Fix f) {
      return new Point(
          f.timeMs() / 1000,
          0,
          -1,
          0,
          (int) Math.round(f.lon() * 1e7),
          (int) Math.round(f.lat() * 1e7),
          Math.max(0, f.altitude()) * 10,
          Math.floorMod(f.heading(), 360) * 100,
          f.satellites(),
          f.speedKmh(),
          10, // HDOP 1.0
          0,
          List.of(
              List.of(new Io(IO_IGNITION, f.ignition() ? 1 : 0), new Io(IO_GSM, f.gsmSignal())),
              List.of(new Io(IO_POWER_MV, f.voltageMv())),
              List.of(new Io(IO_ODOMETER, f.odometerMeters())),
              List.of()));
    }

    public double latitudeDegrees() {
      return lat / 1e7;
    }

    public double longitudeDegrees() {
      return lon / 1e7;
    }
  }

  /** Задалсан фрейм. {@code records} — зөвхөн команд 1, 68 (бусад үед хоосон). */
  public record Packet(long imei, int command, int recordsLeft, List<Point> records) {
    public Packet {
      records = List.copyOf(records);
    }
  }

  /** CRC-16/KERMIT (poly 0x1021 reflected, init 0). */
  public static int crc16(ByteBuf buf, int from, int length) {
    int crc = 0;
    for (int i = from; i < from + length; i++) {
      crc ^= buf.getUnsignedByte(i);
      for (int b = 0; b < 8; b++) {
        crc = (crc & 1) != 0 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
      }
    }
    return crc;
  }

  public static void writeRecords(ByteBuf out, String imei, List<Fix> fixes) {
    List<Point> records = new ArrayList<>(fixes.size());
    for (Fix f : fixes) {
      records.add(Point.of(f));
    }
    writePacket(out, new Packet(Long.parseLong(imei), RECORDS, 0, records));
  }

  /** Команд 1 эсвэл 68-ийн бичлэгтэй фрейм. */
  public static void writePacket(ByteBuf out, Packet p) {
    boolean extended = p.command() == EXTENDED_RECORDS;
    if (!extended && p.command() != RECORDS) {
      throw new IllegalArgumentException("команд 1 эсвэл 68");
    }
    int lengthAt = out.writerIndex();
    out.writeShort(0);
    int start = out.writerIndex();
    out.writeLong(p.imei());
    out.writeByte(p.command());
    out.writeByte(p.recordsLeft());
    out.writeByte(p.records().size());
    for (Point r : p.records()) {
      out.writeInt((int) r.timestamp());
      out.writeByte(r.timestampExtension());
      if (extended) {
        out.writeByte(r.recordExtension());
      }
      out.writeByte(r.priority());
      out.writeInt(r.lon());
      out.writeInt(r.lat());
      out.writeShort(r.altitude());
      out.writeShort(r.angle());
      out.writeByte(r.satellites());
      out.writeShort(r.speed());
      out.writeByte(r.hdop());
      if (extended) {
        out.writeShort(r.event());
      } else {
        out.writeByte(r.event());
      }
      for (int g = 0; g < 4; g++) {
        List<Io> group = r.io().get(g);
        out.writeByte(group.size());
        for (Io io : group) {
          if (extended) {
            out.writeShort(io.id());
          } else {
            out.writeByte(io.id());
          }
          switch (g) {
            case 0 -> out.writeByte((int) io.value());
            case 1 -> out.writeShort((int) io.value());
            case 2 -> out.writeInt((int) io.value());
            default -> out.writeLong(io.value());
          }
        }
      }
    }
    finish(out, lengthAt, start);
  }

  /** Серверийн хариу: команд 100, {@code 1} = хүлээн авлаа. */
  public static void writeAck(ByteBuf out, boolean accepted) {
    int lengthAt = out.writerIndex();
    out.writeShort(0);
    int start = out.writerIndex();
    out.writeByte(ACK);
    out.writeByte(accepted ? 1 : 0);
    finish(out, lengthAt, start);
  }

  private static void finish(ByteBuf out, int lengthAt, int start) {
    int length = out.writerIndex() - start;
    if (length > 0xFFFF) {
      throw new IllegalArgumentException("фрейм хэт урт: " + length);
    }
    out.setShort(lengthAt, length);
    out.writeShort(crc16(out, start, length));
  }

  /** Бүтэн фрейм ({@code урт + 4} байт) бэлэн бол түүний урт, үгүй бол -1. */
  public static int frameLength(ByteBuf in) {
    if (in.readableBytes() < 2) {
      return -1;
    }
    int total = in.getUnsignedShort(in.readerIndex()) + FRAME_OVERHEAD;
    return in.readableBytes() < total ? -1 : total;
  }

  /** Фреймийн CRC-ийг шалгаж payload-ыг (урт, CRC-гүй) буцаана. */
  public static ByteBuf payload(ByteBuf frame) {
    int length = frame.readUnsignedShort();
    if (frame.readableBytes() != length + 2) {
      throw new MalformedPacketException(
          "Ruptela: урт " + length + " ≠ " + (frame.readableBytes() - 2));
    }
    int start = frame.readerIndex();
    int expected = frame.getUnsignedShort(start + length);
    int actual = crc16(frame, start, length);
    if (expected != actual) {
      throw new MalformedPacketException(
          String.format("Ruptela: CRC %04X ≠ %04X", expected, actual));
    }
    return frame.readSlice(length);
  }

  /** Төхөөрөмжийн фрейм. Команд 1, 68-ийн бичлэгийг бүрэн задалж, илүү/дутуу байтыг алдаа гэнэ. */
  public static Packet readPacket(ByteBuf frame) {
    ByteBuf p = payload(frame);
    try {
      long imei = p.readLong();
      int command = p.readUnsignedByte();
      if (command != RECORDS && command != EXTENDED_RECORDS) {
        p.skipBytes(p.readableBytes());
        return new Packet(imei, command, 0, List.of());
      }
      boolean extended = command == EXTENDED_RECORDS;
      int left = p.readUnsignedByte();
      int count = p.readUnsignedByte();
      List<Point> records = new ArrayList<>(count);
      for (int i = 0; i < count; i++) {
        records.add(readRecord(p, extended));
      }
      if (p.isReadable()) {
        throw new MalformedPacketException("Ruptela: илүү " + p.readableBytes() + " байт");
      }
      return new Packet(imei, command, left, records);
    } catch (IndexOutOfBoundsException e) {
      throw new MalformedPacketException("Ruptela: payload дутуу", e);
    }
  }

  private static Point readRecord(ByteBuf p, boolean extended) {
    long timestamp = p.readUnsignedInt();
    int tsExt = p.readUnsignedByte();
    int recExt = extended ? p.readUnsignedByte() : -1;
    int priority = p.readUnsignedByte();
    int lon = p.readInt();
    int lat = p.readInt();
    int altitude = p.readUnsignedShort();
    int angle = p.readUnsignedShort();
    int satellites = p.readUnsignedByte();
    int speed = p.readUnsignedShort();
    int hdop = p.readUnsignedByte();
    int event = extended ? p.readUnsignedShort() : p.readUnsignedByte();
    List<List<Io>> io = new ArrayList<>(4);
    for (int g = 0; g < 4; g++) {
      int n = p.readUnsignedByte();
      List<Io> group = new ArrayList<>(n);
      for (int i = 0; i < n; i++) {
        int id = extended ? p.readUnsignedShort() : p.readUnsignedByte();
        long value =
            switch (g) {
              case 0 -> p.readUnsignedByte();
              case 1 -> p.readUnsignedShort();
              case 2 -> p.readUnsignedInt();
              default -> p.readLong();
            };
        group.add(new Io(id, value));
      }
      io.add(group);
    }
    return new Point(
        timestamp,
        tsExt,
        recExt,
        priority,
        lon,
        lat,
        altitude,
        angle,
        satellites,
        speed,
        hdop,
        event,
        io);
  }
}
