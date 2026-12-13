package mn.nomada.sim.teltonika;

import io.netty.buffer.ByteBuf;

/** CRC-16/IBM (ARC): polynomial 0x8005 reflected (0xA001), init 0, no final XOR. Teltonika AVL. */
public final class Crc16Ibm {
  private Crc16Ibm() {}

  public static int compute(ByteBuf buf, int index, int length) {
    int crc = 0;
    for (int i = index; i < index + length; i++) {
      crc ^= buf.getUnsignedByte(i);
      for (int bit = 0; bit < 8; bit++) {
        crc = (crc & 1) != 0 ? (crc >>> 1) ^ 0xA001 : crc >>> 1;
      }
    }
    return crc;
  }
}
