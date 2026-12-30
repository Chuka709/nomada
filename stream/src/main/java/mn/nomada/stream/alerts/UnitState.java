package mn.nomada.stream.alerts;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/** Нэг машины тооцооны төлөв: бүх дүрэмд нийтлэг хэсэг ба дүрэм тус бүрийнх. RocksDB-д байтаар. */
final class UnitState {

  private static final int FORMAT = 4;

  /** Цаг ба байрлал. */
  record Spot(long t, double lat, double lon) {
    /** Байршил мэдэгдэхгүй (координат нь NaN). */
    boolean unknown() {
      return Double.isNaN(lat);
    }
  }

  /** Мэдрэгчийн сүүлийн хэмжилт; утгагүй бол {@code value == null}. */
  record Measured(long t, @Nullable Double value) {}

  /** Нэг анхааруулгын турш хязгаараас хамгийн их хазайсан утга. */
  record Worst(Sensor.Label label, boolean above, double limit, double value) {}

  /** Дүрэм тус бүрийн төлөв ({@code api/src/alerts/evaluate.ts}-ийн хувьсагчид). */
  static final class RuleState {
    final int logicHash;
    boolean armed;
    boolean inZone;

    /** Нөхцөл биелж эхэлсэн. */
    @Nullable Spot since;

    @Nullable Double max;
    long cooldownUntil = Long.MIN_VALUE;

    /** Мэдэгдсэн, үргэлжилж буй анхааруулгын {@code AlertEvent}: дуусахад нь нөхөж илгээнэ. */
    byte @Nullable [] open;

    /** Мэдрэгчийн нөхцөл тус бүрийн сүүлийн хэмжилт ({@link Rule#sensors}-ийн дарааллаар). */
    @Nullable Measured[] sensors = {};

    /** Мөн дарааллаар; нөхцөл биелээгүй бол null. */
    @Nullable Worst[] worst = {};

    RuleState(int logicHash, boolean armed) {
      this.logicHash = logicHash;
      this.armed = armed;
    }
  }

  long lastT = Long.MIN_VALUE;
  @Nullable Double speed;
  @Nullable Boolean ignition;

  /** Зогссон байрлал; хөдөлмөгц null. */
  @Nullable Spot stop;

  /** Байгууллага: хугацаагаар шалгахад бичлэг байхгүй. */
  String tenant = "";

  /** Аливаа бичлэгийг gateway хүлээн авсан сүүлийн цаг: холболт. */
  long lastSeen = Long.MIN_VALUE;

  /** Байршилгүй бичлэгийн (дохио) сүүлийн цаг, төхөөрөмжийнхөөр. */
  long lastSignalT = Long.MIN_VALUE;

  /** Сүүлийн хүчинтэй байршил. */
  @Nullable Spot last;

  boolean moving;

  /** Асаалт нэг удаа ч асаж байсан: үгүй бол утас нь холбогдоогүй байж болно. */
  boolean ignitionWorks;

  /** Асаалтгүй зогссон газар, түүнээс чирсэн эсэх. */
  @Nullable Spot park;

  boolean tow;

  /** Хэвийн хүчдэл нэг удаа ч ирсэн: хэмждэггүй төхөөрөмж үргэлж 0 илгээдэг. */
  boolean powerWorks;

  boolean powerLow;
  long cutAt = Long.MIN_VALUE;
  long sosAt = Long.MIN_VALUE;

  /** Хожуу ирсэн хуучин SOS: давтан дохиог нь нэгтгэнэ. */
  long oldSosAt = Long.MIN_VALUE;

  /** GPS дохиогүй эхний бичлэг; хүчинтэй байршил ирмэгц арилна. */
  long noFixAt = Long.MIN_VALUE;

  final Map<UUID, RuleState> rules = new HashMap<>();

  byte[] toBytes() {
    ByteArrayOutputStream bytes = new ByteArrayOutputStream(64 + rules.size() * 48);
    try (DataOutputStream out = new DataOutputStream(bytes)) {
      out.writeByte(FORMAT);
      out.writeLong(lastT);
      writeDouble(out, speed);
      out.writeByte(ignition == null ? -1 : ignition ? 1 : 0);
      writeSpot(out, stop);
      out.writeUTF(tenant);
      out.writeLong(lastSeen);
      out.writeLong(lastSignalT);
      writeSpot(out, last);
      out.writeBoolean(moving);
      out.writeBoolean(ignitionWorks);
      writeSpot(out, park);
      out.writeBoolean(tow);
      out.writeBoolean(powerWorks);
      out.writeBoolean(powerLow);
      out.writeLong(cutAt);
      out.writeLong(sosAt);
      out.writeLong(oldSosAt);
      out.writeShort(rules.size());
      for (Map.Entry<UUID, RuleState> e : rules.entrySet()) {
        RuleState r = e.getValue();
        out.writeLong(e.getKey().getMostSignificantBits());
        out.writeLong(e.getKey().getLeastSignificantBits());
        out.writeInt(r.logicHash);
        out.writeBoolean(r.armed);
        out.writeBoolean(r.inZone);
        writeSpot(out, r.since);
        writeDouble(out, r.max);
        out.writeLong(r.cooldownUntil);
        byte[] open = r.open;
        out.writeInt(open == null ? -1 : open.length);
        if (open != null) {
          out.write(open);
        }
        out.writeByte(r.sensors.length);
        for (Measured m : r.sensors) {
          out.writeBoolean(m != null);
          if (m != null) {
            out.writeLong(m.t());
            writeDouble(out, m.value());
          }
        }
        for (Worst w : r.worst) {
          out.writeBoolean(w != null);
          if (w != null) {
            out.writeUTF(w.label().name());
            out.writeUTF(w.label().kind());
            out.writeUTF(w.label().unit());
            out.writeBoolean(w.above());
            out.writeDouble(w.limit());
            out.writeDouble(w.value());
          }
        }
      }
      // Төгсгөлд нэмсэн талбарыг өмнөх хувилбар уншихгүй орхино: FORMAT хэвээр тул буцаж болно.
      out.writeLong(noFixAt);
    } catch (IOException e) {
      throw new UncheckedIOException(e); // санах ойд бичихэд гарахгүй
    }
    return bytes.toByteArray();
  }

  static UnitState fromBytes(byte @Nullable [] bytes) {
    UnitState s = new UnitState();
    if (bytes == null) {
      return s;
    }
    try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(bytes))) {
      int format = in.readByte();
      if (format < 1 || format > FORMAT) {
        throw new IllegalStateException("анхааруулгын төлөвийн хувилбар: " + format);
      }
      s.lastT = in.readLong();
      s.speed = readDouble(in);
      int ign = in.readByte();
      s.ignition = ign < 0 ? null : Boolean.valueOf(ign == 1);
      s.stop = readSpot(in);
      if (format >= 2) {
        s.tenant = in.readUTF();
        s.lastSeen = in.readLong();
        s.lastSignalT = in.readLong();
        s.last = readSpot(in);
        s.moving = in.readBoolean();
        s.ignitionWorks = in.readBoolean();
        s.park = readSpot(in);
        s.tow = in.readBoolean();
        s.powerWorks = in.readBoolean();
        s.powerLow = in.readBoolean();
        s.cutAt = in.readLong();
        s.sosAt = in.readLong();
        s.oldSosAt = in.readLong();
      }
      int n = in.readShort();
      for (int i = 0; i < n; i++) {
        UUID id = new UUID(in.readLong(), in.readLong());
        RuleState r = new RuleState(in.readInt(), in.readBoolean());
        r.inZone = in.readBoolean();
        r.since = readSpot(in);
        r.max = readDouble(in);
        r.cooldownUntil = in.readLong();
        int len = in.readInt();
        r.open = len < 0 ? null : in.readNBytes(len);
        if (format >= 3) {
          r.sensors = new Measured[in.readByte()];
          for (int k = 0; k < r.sensors.length; k++) {
            r.sensors[k] = in.readBoolean() ? new Measured(in.readLong(), readDouble(in)) : null;
          }
          r.worst = new Worst[r.sensors.length];
          for (int k = 0; format >= 4 && k < r.worst.length; k++) {
            r.worst[k] =
                in.readBoolean()
                    ? new Worst(
                        new Sensor.Label(in.readUTF(), in.readUTF(), in.readUTF()),
                        in.readBoolean(),
                        in.readDouble(),
                        in.readDouble())
                    : null;
          }
        }
        s.rules.put(id, r);
      }
      if (in.available() >= Long.BYTES) {
        s.noFixAt = in.readLong();
      }
      return s;
    } catch (IOException e) {
      throw new UncheckedIOException("анхааруулгын төлөв эвдэрсэн", e);
    }
  }

  private static void writeSpot(DataOutputStream out, @Nullable Spot s) throws IOException {
    out.writeBoolean(s != null);
    if (s != null) {
      out.writeLong(s.t());
      out.writeDouble(s.lat());
      out.writeDouble(s.lon());
    }
  }

  private static @Nullable Spot readSpot(DataInputStream in) throws IOException {
    return in.readBoolean() ? new Spot(in.readLong(), in.readDouble(), in.readDouble()) : null;
  }

  /** NaN — утгагүй. */
  private static void writeDouble(DataOutputStream out, @Nullable Double v) throws IOException {
    out.writeDouble(v == null ? Double.NaN : v);
  }

  private static @Nullable Double readDouble(DataInputStream in) throws IOException {
    double v = in.readDouble();
    return Double.isNaN(v) ? null : v;
  }
}
