package mn.nomada.sim.teltonika;

import java.util.List;
import org.jspecify.annotations.Nullable;

/**
 * Teltonika AVL бичлэг (Codec 8 / 8E). Координат нь градус × 10⁷, хурд км/ц, өндөр м.
 *
 * @param totalIo «N of total IO» талбар — төхөөрөмж бичсэнээр нь хадгална (encode хийхэд дахин
 *     тооцохгүй)
 * @param io өргөнөөр (1, 2, 4, 8 байт) бүлэглэсэн IO
 * @param ioVariable зөвхөн Codec 8E: хувьсах урттай (NX) IO
 */
public record AvlRecord(
    long timestampMs,
    int priority,
    int longitudeE7,
    int latitudeE7,
    int altitude,
    int angle,
    int satellites,
    int speed,
    int eventIoId,
    int totalIo,
    List<IoValue> io,
    List<IoBytes> ioVariable) {

  public AvlRecord {
    io = List.copyOf(io);
    ioVariable = List.copyOf(ioVariable);
  }

  /** Тогтмол өргөнтэй IO. */
  public record IoValue(int width, int id, long value) {
    public IoValue {
      if (width != 1 && width != 2 && width != 4 && width != 8) {
        throw new IllegalArgumentException("IO өргөн: " + width);
      }
    }
  }

  /** Codec 8E-ийн NX IO. */
  public static final class IoBytes {
    private final int id;
    private final byte[] value;

    public IoBytes(int id, byte[] value) {
      this.id = id;
      this.value = value.clone();
    }

    public int id() {
      return id;
    }

    public byte[] value() {
      return value.clone();
    }

    @Override
    public boolean equals(@Nullable Object o) {
      return o instanceof IoBytes other
          && other.id == id
          && java.util.Arrays.equals(other.value, value);
    }

    @Override
    public int hashCode() {
      return 31 * id + java.util.Arrays.hashCode(value);
    }

    @Override
    public String toString() {
      return "IoBytes[id=" + id + ", len=" + value.length + "]";
    }
  }
}
