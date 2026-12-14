package mn.nomada.sim;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.time.Duration;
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
  void resolvesProtocolAndCodec() {
    assertEquals("teltonika", Main.Run.resolveProtocol("teltonika", "8").name());
    assertEquals("teltonika-8e", Main.Run.resolveProtocol("Teltonika", "8E").name());
    assertEquals("gt06", Main.Run.resolveProtocol("gt06", "8").name());
    assertEquals(5039, Main.Run.resolveProtocol("wialon", "8").defaultPort());
    assertThrows(IllegalArgumentException.class, () -> Main.Run.resolveProtocol("gt06", "8e"));
    assertThrows(IllegalArgumentException.class, () -> Main.Run.resolveProtocol("teltonika", "12"));
    assertEquals(5013, Main.Run.resolveProtocol("h02", "8").defaultPort());
    assertEquals("gps103", Main.Run.resolveProtocol("TK103B", "8").name());
    assertEquals(5001, Main.Run.resolveProtocol("gps103", "8").defaultPort());
    assertEquals(5046, Main.Run.resolveProtocol("ruptela", "8").defaultPort());
    assertThrows(IllegalArgumentException.class, () -> Main.Run.resolveProtocol("ruptela", "8e"));
    assertEquals(5020, Main.Run.resolveProtocol("meitrack", "8").defaultPort());
    assertEquals("meitrack-ccc", Main.Run.resolveProtocol("meitrack-ccc", "8").name());
    assertEquals(5124, Main.Run.resolveProtocol("fifotrack", "8").defaultPort());
    assertEquals("fifotrack-a03", Main.Run.resolveProtocol("fifotrack-a03", "8").name());
    assertThrows(IllegalArgumentException.class, () -> Main.Run.resolveProtocol("suntech", "8"));
  }

  @Test
  void invalidInputExitsWithErrorNotLoss() {
    // 2 = алдагдалтай (EXIT_LOSS); буруу оролт, гүйцэтгэлийн алдаа үүнтэй андуурагдах ёсгүй.
    assertEquals(Main.EXIT_ERROR, Main.commandLine().execute("run", "--interval=abc"));
    assertEquals(Main.EXIT_ERROR, Main.commandLine().execute("bogus"));
    assertEquals(Main.EXIT_ERROR, Main.commandLine().execute("run", "--count=1", "--count=2"));
    assertEquals(Main.EXIT_ERROR, Main.commandLine().execute("run", "--codec=12"));
    assertEquals(Main.EXIT_ERROR, Main.commandLine().execute("run", "--mode=chaos"));
    assertEquals(
        Main.EXIT_ERROR,
        Main.commandLine().execute("run", "--mode=blackbox", "--duration=20s", "--outage=30s"));
  }

  @Test
  void modeDefaultsShare() {
    Main.Run run = new Main.Run();
    run.mode = mn.nomada.sim.client.Scenario.Mode.MALFORMED;
    assertEquals(0.01, run.scenario().share());
    run.share = 0.5;
    assertEquals(0.5, run.scenario().share());
    run.mode = mn.nomada.sim.client.Scenario.Mode.STORM; // анхдагч --outage=30s storm-д хамаарахгүй
    assertEquals(Duration.ZERO, run.scenario().outage());
  }
}
