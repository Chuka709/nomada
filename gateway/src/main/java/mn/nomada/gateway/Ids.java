package mn.nomada.gateway;

import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;

/** RawPacket-ийн packet_id (UUIDv7, RFC 9562) болон W3C trace id. */
public final class Ids {

  private static final SecureRandom SEED = new SecureRandom();
  private static final HexFormat HEX = HexFormat.of();

  private Ids() {}

  /** 48 бит мс цаг + 74 бит санамсаргүй: цагаар эрэмбэлэгдэнэ. */
  public static UUID uuidV7(long epochMillis) {
    ThreadLocalRandom random = ThreadLocalRandom.current();
    long msb = (epochMillis << 16) | 0x7000L | (random.nextInt() & 0x0FFFL);
    long lsb = (random.nextLong() & 0x3FFF_FFFF_FFFF_FFFFL) | 0x8000_0000_0000_0000L;
    return new UUID(msb, lsb);
  }

  /** 32 hex (16 байт), бүгд тэг биш. */
  public static String traceId() {
    byte[] bytes = new byte[16];
    ThreadLocalRandom.current().nextBytes(bytes);
    bytes[0] |= 1;
    return HEX.formatHex(bytes);
  }

  /** Процессын instance-ийн санамсаргүй дагавар (hostname давхцахад). */
  public static String shortRandom() {
    return Integer.toHexString(SEED.nextInt() & 0xFFFF);
  }
}
