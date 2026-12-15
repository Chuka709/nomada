package mn.nomada.gateway;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** {@code register --unit-ids}: симуляторын IMEI → seed-ийн unit. */
class RegisterUnitIdsTest {

  private static final String A = "019b76e9-ea43-79a3-b257-2cd6c128c5c7";
  private static final String B = "019b76e9-ea43-79a3-b257-2cd6c128c5c8";

  @TempDir Path dir;

  private Path file(String content) throws IOException {
    Path f = dir.resolve("units.txt");
    Files.writeString(f, content, StandardCharsets.UTF_8);
    return f;
  }

  @Test
  void readsInOrderSkippingBlankAndComments() throws IOException {
    List<UUID> ids = Main.readUnitIds(file("# small\n" + A + "\n\n  " + B + "  \n"), 2);
    assertEquals(List.of(UUID.fromString(A), UUID.fromString(B)), ids);
  }

  @Test
  void takesOnlyCount() throws IOException {
    assertEquals(List.of(UUID.fromString(A)), Main.readUnitIds(file(A + "\n" + B + "\n"), 1));
  }

  @Test
  void tooFewUnitsFails() throws IOException {
    Path f = file(A + "\n");
    IllegalArgumentException e =
        assertThrows(IllegalArgumentException.class, () -> Main.readUnitIds(f, 2));
    assertTrue(String.valueOf(e.getMessage()).contains("--count=2"), e.getMessage());
  }

  @Test
  void badLineNamesLine() throws IOException {
    Path f = file(A + "\nnot-a-uuid\n");
    IllegalArgumentException e =
        assertThrows(IllegalArgumentException.class, () -> Main.readUnitIds(f, 2));
    assertTrue(String.valueOf(e.getMessage()).contains(":2:"), e.getMessage());
  }
}
