package mn.nomada.sim.client;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.time.Duration;
import org.junit.jupiter.api.Test;

class SimulationTest {
  @Test
  void formatsDurationsLikeCliInput() {
    assertEquals("500ms", Simulation.human(Duration.ofMillis(500)));
    assertEquals("1500ms", Simulation.human(Duration.ofMillis(1500)));
    assertEquals("10s", Simulation.human(Duration.ofSeconds(10)));
    assertEquals("5m", Simulation.human(Duration.ofMinutes(5)));
    assertEquals("24h", Simulation.human(Duration.ofHours(24)));
    assertEquals("0s", Simulation.human(Duration.ZERO));
  }
}
