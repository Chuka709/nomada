package mn.nomada.sim.teltonika;

/** Пакет протоколын бүтцэд нийцэхгүй (урт, CRC, codec, тоо). */
public final class MalformedPacketException extends RuntimeException {
  private static final long serialVersionUID = 1L;

  public MalformedPacketException(String message) {
    super(message);
  }

  public MalformedPacketException(String message, Throwable cause) {
    super(message, cause);
  }
}
