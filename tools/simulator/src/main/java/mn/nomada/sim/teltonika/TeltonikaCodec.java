package mn.nomada.sim.teltonika;

import io.netty.buffer.ByteBuf;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import mn.nomada.sim.proto.MalformedPacketException;
import mn.nomada.sim.teltonika.AvlRecord.IoBytes;
import mn.nomada.sim.teltonika.AvlRecord.IoValue;

/**
 * Teltonika TCP: IMEI нэвтрэлт ба AVL пакет (Codec 8, Codec 8 Extended).
 *
 * <p>Пакет: preamble (4 байт 0) | өгөгдлийн урт (4) | codec (1) | N1 (1) | бичлэгүүд | N2 (1) | CRC
 * (4; CRC-16/IBM нь codec-оос N2 хүртэл). Сервер бичлэгийн тоог 4 байт integer-ээр ACK хийнэ.
 */
public final class TeltonikaCodec {
  public static final int CODEC_8 = 0x08;
  public static final int CODEC_8E = 0x8E;

  /** IMEI нэвтрэлтийг зөвшөөрсөн хариу. */
  public static final int LOGIN_ACCEPTED = 0x01;

  /** Preamble + урт + CRC. */
  public static final int FRAME_OVERHEAD = 12;

  private static final int[] WIDTHS = {1, 2, 4, 8};

  private TeltonikaCodec() {}

  public static void writeLogin(ByteBuf out, String imei) {
    byte[] ascii = imei.getBytes(StandardCharsets.US_ASCII);
    out.writeShort(ascii.length);
    out.writeBytes(ascii);
  }

  /** Бүтэн пакетыг (preamble-ээс CRC хүртэл) {@code out}-д бичнэ. */
  public static void writeAvl(ByteBuf out, int codec, List<AvlRecord> records) {
    checkCodec(codec);
    if (records.isEmpty() || records.size() > 255) {
      throw new IllegalArgumentException("Бичлэгийн тоо 1–255: " + records.size());
    }
    out.writeInt(0);
    int lengthIndex = out.writerIndex();
    out.writeInt(0);
    int dataStart = out.writerIndex();
    out.writeByte(codec);
    out.writeByte(records.size());
    boolean extended = codec == CODEC_8E;
    for (AvlRecord r : records) {
      writeRecord(out, extended, r);
    }
    out.writeByte(records.size());
    int dataLength = out.writerIndex() - dataStart;
    out.setInt(lengthIndex, dataLength);
    out.writeInt(Crc16Ibm.compute(out, dataStart, dataLength));
  }

  private static void writeRecord(ByteBuf out, boolean extended, AvlRecord r) {
    out.writeLong(r.timestampMs());
    out.writeByte(r.priority());
    out.writeInt(r.longitudeE7());
    out.writeInt(r.latitudeE7());
    out.writeShort(r.altitude());
    out.writeShort(r.angle());
    out.writeByte(r.satellites());
    out.writeShort(r.speed());
    writeCount(out, extended, r.eventIoId());
    writeCount(out, extended, r.totalIo());
    for (int width : WIDTHS) {
      List<IoValue> group = r.io().stream().filter(v -> v.width() == width).toList();
      writeCount(out, extended, group.size());
      for (IoValue v : group) {
        writeCount(out, extended, v.id());
        switch (width) {
          case 1 -> out.writeByte((int) v.value());
          case 2 -> out.writeShort((int) v.value());
          case 4 -> out.writeInt((int) v.value());
          default -> out.writeLong(v.value());
        }
      }
    }
    if (extended) {
      out.writeShort(r.ioVariable().size());
      for (IoBytes v : r.ioVariable()) {
        byte[] value = v.value();
        out.writeShort(v.id());
        out.writeShort(value.length);
        out.writeBytes(value);
      }
    } else if (!r.ioVariable().isEmpty()) {
      throw new IllegalArgumentException("NX IO зөвхөн Codec 8E-д");
    }
  }

  private static void writeCount(ByteBuf out, boolean extended, int value) {
    if (extended) {
      out.writeShort(value);
    } else {
      out.writeByte(value);
    }
  }

  /** Задалсан пакет. */
  public record Packet(int codec, List<AvlRecord> records) {
    public Packet {
      records = List.copyOf(records);
    }
  }

  /**
   * Бүтэн пакетыг ({@code frame}-ийн уншигдах бүх байт) задлана. Preamble, урт, codec, N1 = N2,
   * CRC-г шалгана; {@code frame}-ийн readerIndex-ийг өөрчлөхгүй.
   */
  public static Packet readAvl(ByteBuf frame) {
    int start = frame.readerIndex();
    int total = frame.readableBytes();
    if (total < FRAME_OVERHEAD + 3) {
      throw new MalformedPacketException("Пакет хэт богино: " + total);
    }
    if (frame.getInt(start) != 0) {
      throw new MalformedPacketException("Preamble 0 биш");
    }
    long dataLength = frame.getUnsignedInt(start + 4);
    if (dataLength + FRAME_OVERHEAD != total) {
      throw new MalformedPacketException(
          "Урт таарахгүй: талбар " + dataLength + ", пакет " + total);
    }
    int dataStart = start + 8;
    int crc = frame.getInt(dataStart + (int) dataLength);
    int expected = Crc16Ibm.compute(frame, dataStart, (int) dataLength);
    if (crc != expected) {
      throw new MalformedPacketException(
          String.format("CRC буруу: 0x%04x, хүлээсэн 0x%04x", crc, expected));
    }
    ByteBuf data = frame.slice(dataStart, (int) dataLength);
    try {
      int codec = data.readUnsignedByte();
      checkCodec(codec);
      int count = data.readUnsignedByte();
      boolean extended = codec == CODEC_8E;
      List<AvlRecord> records = new ArrayList<>(count);
      for (int i = 0; i < count; i++) {
        records.add(readRecord(data, extended));
      }
      int count2 = data.readUnsignedByte();
      if (count2 != count || data.isReadable()) {
        throw new MalformedPacketException(
            "Бичлэгийн тоо/урт таарахгүй: N1=" + count + ", N2=" + count2);
      }
      return new Packet(codec, records);
    } catch (IndexOutOfBoundsException e) {
      throw new MalformedPacketException("Пакет дутуу", e);
    } catch (IllegalArgumentException e) {
      throw new MalformedPacketException(String.valueOf(e.getMessage()), e);
    }
  }

  private static AvlRecord readRecord(ByteBuf in, boolean extended) {
    long timestamp = in.readLong();
    int priority = in.readUnsignedByte();
    int longitude = in.readInt();
    int latitude = in.readInt();
    int altitude = in.readShort();
    int angle = in.readUnsignedShort();
    int satellites = in.readUnsignedByte();
    int speed = in.readUnsignedShort();
    int eventIoId = readCount(in, extended);
    int totalIo = readCount(in, extended);
    List<IoValue> io = new ArrayList<>();
    for (int width : WIDTHS) {
      int n = readCount(in, extended);
      for (int i = 0; i < n; i++) {
        int id = readCount(in, extended);
        long value =
            switch (width) {
              case 1 -> in.readUnsignedByte();
              case 2 -> in.readUnsignedShort();
              case 4 -> in.readUnsignedInt();
              default -> in.readLong();
            };
        io.add(new IoValue(width, id, value));
      }
    }
    List<IoBytes> variable = new ArrayList<>();
    if (extended) {
      int n = in.readUnsignedShort();
      for (int i = 0; i < n; i++) {
        int id = in.readUnsignedShort();
        byte[] value = new byte[in.readUnsignedShort()];
        in.readBytes(value);
        variable.add(new IoBytes(id, value));
      }
    }
    return new AvlRecord(
        timestamp,
        priority,
        longitude,
        latitude,
        altitude,
        angle,
        satellites,
        speed,
        eventIoId,
        totalIo,
        io,
        variable);
  }

  private static int readCount(ByteBuf in, boolean extended) {
    return extended ? in.readUnsignedShort() : in.readUnsignedByte();
  }

  private static void checkCodec(int codec) {
    if (codec != CODEC_8 && codec != CODEC_8E) {
      throw new IllegalArgumentException(String.format("Codec дэмжигдээгүй: 0x%02x", codec));
    }
  }
}
