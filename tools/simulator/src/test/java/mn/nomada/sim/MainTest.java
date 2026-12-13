package mn.nomada.sim;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.time.Duration;
import mn.nomada.sim.teltonika.TeltonikaCodec;
import org.junit.jupiter.api.Test;
import picocli.CommandLine;

class MainTest {
  @Test
  void parsesShortDurations() {
    Main.DurationConverter c = new Main.DurationConverter();
    assertEquals(Duration.ZERO, c.convert("0"));
    assertEquals(Duration.ofMillis(500), c.convert("500ms"));
    assertEquals(Duration.ofSeconds(10), c.convert("10s"));
    assertEquals(Duration.ofMinutes(5), c.convert("5m"));
    assertEquals(Duration.ofHours(24), c.convert("24H"));
    assertThrows(CommandLine.TypeConversionException.class, () -> c.convert("10"));
    assertThrows(CommandLine.TypeConversionException.class, () -> c.convert("s"));
    assertThrows(CommandLine.TypeConversionException.class, () -> c.convert("10d"));
  }

  @Test
  void parsesCodec() {
    assertEquals(TeltonikaCodec.CODEC_8, Main.Run.parseCodec("8"));
    assertEquals(TeltonikaCodec.CODEC_8E, Main.Run.parseCodec("8E"));
    assertThrows(IllegalArgumentException.class, () -> Main.Run.parseCodec("12"));
  }

  @Test
  void rejectsInvalidOptions() {
    assertEquals(2, Main.commandLine().execute("run", "--interval=abc"));
    assertEquals(2, Main.commandLine().execute("bogus"));
  }
}
