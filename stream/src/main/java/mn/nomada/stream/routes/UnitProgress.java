package mn.nomada.stream.routes;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.jspecify.annotations.Nullable;

/** Нэг машины маршрутын явц. RocksDB-д байтаар. */
final class UnitProgress {

  private static final int FORMAT = 1;

  /** Цагийн дарааллаар ирсэн бичлэгийн нэг урсгал: шууд ба хожуу ирсэн. */
  static final class Lane {
    long lastT = Long.MIN_VALUE;
    double lat;
    double lon;
    boolean stopped;

    /** Радиуст орсон цаг, цэгээр; гармагц хасна. */
    final Map<UUID, Long> entered = new HashMap<>();
  }

  /** Илгээсэн үйл явдал. */
  static final class StopState {
    @Nullable Long arrivedAt;
    @Nullable Long departedAt;
  }

  final Lane live = new Lane();
  final Lane late = new Lane();
  final Map<UUID, StopState> stops = new HashMap<>();

  /** Дууссан маршрут, хасагдсан цэгийг мартана. */
  void retain(List<RouteBook.Route> routes) {
    Set<UUID> known =
        routes.stream()
            .flatMap(r -> r.stops().stream())
            .map(RouteBook.Stop::id)
            .collect(Collectors.toSet());
    stops.keySet().retainAll(known);
    live.entered.keySet().retainAll(known);
    late.entered.keySet().retainAll(known);
  }

  byte[] toBytes() {
    ByteArrayOutputStream bytes = new ByteArrayOutputStream(80 + stops.size() * 32);
    try (DataOutputStream out = new DataOutputStream(bytes)) {
      out.writeByte(FORMAT);
      write(out, live);
      write(out, late);
      out.writeShort(stops.size());
      for (Map.Entry<UUID, StopState> e : stops.entrySet()) {
        write(out, e.getKey());
        write(out, e.getValue().arrivedAt);
        write(out, e.getValue().departedAt);
      }
    } catch (IOException e) {
      throw new UncheckedIOException(e); // санах ойд бичихэд гарахгүй
    }
    return bytes.toByteArray();
  }

  static UnitProgress fromBytes(byte @Nullable [] bytes) {
    UnitProgress p = new UnitProgress();
    if (bytes == null) {
      return p;
    }
    try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(bytes))) {
      int format = in.readByte();
      if (format != FORMAT) {
        throw new IllegalStateException("маршрутын явцын хувилбар: " + format);
      }
      read(in, p.live);
      read(in, p.late);
      int n = in.readShort();
      for (int i = 0; i < n; i++) {
        UUID id = readId(in);
        StopState s = new StopState();
        s.arrivedAt = readTime(in);
        s.departedAt = readTime(in);
        p.stops.put(id, s);
      }
      return p;
    } catch (IOException e) {
      throw new UncheckedIOException("маршрутын явц эвдэрсэн", e);
    }
  }

  private static void write(DataOutputStream out, Lane lane) throws IOException {
    out.writeLong(lane.lastT);
    out.writeDouble(lane.lat);
    out.writeDouble(lane.lon);
    out.writeBoolean(lane.stopped);
    out.writeShort(lane.entered.size());
    for (Map.Entry<UUID, Long> e : lane.entered.entrySet()) {
      write(out, e.getKey());
      out.writeLong(e.getValue());
    }
  }

  private static void read(DataInputStream in, Lane lane) throws IOException {
    lane.lastT = in.readLong();
    lane.lat = in.readDouble();
    lane.lon = in.readDouble();
    lane.stopped = in.readBoolean();
    int n = in.readShort();
    for (int i = 0; i < n; i++) {
      lane.entered.put(readId(in), in.readLong());
    }
  }

  private static void write(DataOutputStream out, UUID id) throws IOException {
    out.writeLong(id.getMostSignificantBits());
    out.writeLong(id.getLeastSignificantBits());
  }

  private static UUID readId(DataInputStream in) throws IOException {
    return new UUID(in.readLong(), in.readLong());
  }

  /** Long.MIN_VALUE — байхгүй. */
  private static void write(DataOutputStream out, @Nullable Long t) throws IOException {
    out.writeLong(t == null ? Long.MIN_VALUE : t);
  }

  private static @Nullable Long readTime(DataInputStream in) throws IOException {
    long t = in.readLong();
    return t == Long.MIN_VALUE ? null : Long.valueOf(t);
  }
}
