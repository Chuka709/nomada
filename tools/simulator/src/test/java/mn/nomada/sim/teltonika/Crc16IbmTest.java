package mn.nomada.sim.teltonika;

import static org.junit.jupiter.api.Assertions.assertEquals;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.Unpooled;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;

class Crc16IbmTest {
  @Test
  void matchesStandardCheckValue() {
    // CRC-16/ARC (IBM) каталогийн шалгах утга: "123456789" → 0xBB3D.
    ByteBuf buf = Unpooled.copiedBuffer("123456789", StandardCharsets.US_ASCII);
    assertEquals(0xBB3D, Crc16Ibm.compute(buf, 0, buf.readableBytes()));
  }

  @Test
  void emptyIsZero() {
    assertEquals(0, Crc16Ibm.compute(Unpooled.EMPTY_BUFFER, 0, 0));
  }
}
