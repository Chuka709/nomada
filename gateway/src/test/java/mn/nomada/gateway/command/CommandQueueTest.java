package mn.nomada.gateway.command;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;

import com.google.protobuf.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import mn.nomada.schemas.device.v1.CommandResultStatus;
import mn.nomada.schemas.device.v1.DeviceCommand;
import mn.nomada.schemas.device.v1.DeviceCommandResult;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class CommandQueueTest {

  private static final String IMEI = "356307042441013";
  private static final Instant NOW = Instant.parse("2026-12-16T10:00:00Z");

  private final CommandQueue queue = new CommandQueue();
  private final List<String> notified = new ArrayList<>();

  @BeforeEach
  void setUp() {
    queue.setListener(notified::add);
  }

  static DeviceCommand command(String id, Instant created) {
    return DeviceCommand.newBuilder()
        .setCommandId(id)
        .setDeviceIdentifier(IMEI)
        .setProtocol("teltonika")
        .setType("custom")
        .setText("getgps")
        .setCreatedAt(ts(created))
        .setExpiresAt(ts(created.plus(Duration.ofHours(24))))
        .build();
  }

  static DeviceCommandResult result(String id, CommandResultStatus status, Instant at) {
    return DeviceCommandResult.newBuilder()
        .setCommandId(id)
        .setDeviceIdentifier(IMEI)
        .setStatus(status)
        .setAt(ts(at))
        .build();
  }

  private static String id(@Nullable DeviceCommand command) {
    return Objects.requireNonNull(command, "команд алга").getCommandId();
  }

  static Timestamp ts(Instant instant) {
    return Timestamp.newBuilder().setSeconds(instant.getEpochSecond()).build();
  }

  @Test
  void claimSendAndTakeTheResponseOnce() {
    queue.onCommand(command("c1", NOW), NOW);
    assertEquals(List.of(IMEI), notified);

    DeviceCommand claimed = queue.claim(IMEI, NOW);
    assertNotNull(claimed);
    assertNull(queue.claim(IMEI, NOW), "SENDING үед дахин авахгүй");
    assertNull(queue.takeAwaiting(IMEI, NOW), "SENT бичигдэхээс өмнө хариу биш");

    queue.sent(IMEI, "c1", NOW);
    assertNull(queue.claim(IMEI, NOW), "илгээсэн командыг дахин илгээхгүй");
    assertEquals("c1", id(queue.takeAwaiting(IMEI, NOW.plusSeconds(10))));
    assertNull(queue.takeAwaiting(IMEI, NOW.plusSeconds(11)), "хариу нэг л удаа");
    assertEquals(0, queue.size());
  }

  @Test
  void responseAfterTheWindowIsNotMatched() {
    queue.onCommand(command("c1", NOW), NOW);
    queue.claim(IMEI, NOW);
    queue.sent(IMEI, "c1", NOW);
    assertNull(queue.takeAwaiting(IMEI, NOW.plus(CommandQueue.RESPONSE_WINDOW)));
    assertEquals(0, queue.size());
  }

  @Test
  void kafkaFailureReturnsTheCommandToTheQueue() {
    queue.onCommand(command("c1", NOW), NOW);
    queue.claim(IMEI, NOW);
    queue.release(IMEI, "c1");
    assertEquals("c1", id(queue.claim(IMEI, NOW)));
  }

  @Test
  void expiredCommandsAreNeitherQueuedNorClaimed() {
    queue.onCommand(command("old", NOW.minus(Duration.ofDays(2))), NOW);
    assertEquals(0, queue.size());
    assertEquals(List.of(), notified);

    queue.onCommand(command("c1", NOW), NOW);
    assertNull(queue.claim(IMEI, NOW.plus(Duration.ofHours(25))));
    assertEquals(0, queue.size());
  }

  @Test
  void cancelRemovesOnlyAQueuedCommand() {
    queue.onCommand(command("c1", NOW), NOW);
    queue.onCommand(command("c1", NOW).toBuilder().setCancelled(true).build(), NOW);
    assertNull(queue.claim(IMEI, NOW));

    queue.onCommand(command("c2", NOW.plusSeconds(1)), NOW);
    queue.claim(IMEI, NOW);
    queue.onCommand(command("c2", NOW).toBuilder().setCancelled(true).build(), NOW);
    queue.sent(IMEI, "c2", NOW);
    assertNotNull(queue.takeAwaiting(IMEI, NOW), "илгээж эхэлсний дараах цуцлалт хоцорсон");
  }

  @Test
  void redeliveredCommandDoesNotResetASentOne() {
    DeviceCommand c1 = command("c1", NOW);
    queue.onCommand(c1, NOW);
    queue.claim(IMEI, NOW);
    queue.sent(IMEI, "c1", NOW);
    queue.onCommand(c1, NOW); // outbox relay at-least-once
    assertNull(queue.claim(IMEI, NOW), "дахин илгээхгүй");
    assertEquals(1, notified.size());
  }

  @Test
  void newerCommandReplacesAnAwaitingOne() {
    queue.onCommand(command("c1", NOW), NOW);
    queue.claim(IMEI, NOW);
    queue.sent(IMEI, "c1", NOW);
    queue.onCommand(command("c2", NOW.plusSeconds(60)), NOW.plusSeconds(60));
    assertEquals("c2", id(queue.claim(IMEI, NOW.plusSeconds(60))));
  }

  @Test
  void sentByAnotherInstanceIsOnlyAwaited() {
    queue.onCommand(command("c1", NOW), NOW);
    queue.onResult(result("c1", CommandResultStatus.COMMAND_RESULT_STATUS_SENT, NOW));
    assertNull(queue.claim(IMEI, NOW), "өөр instance илгээсэн");
    assertEquals("c1", id(queue.takeAwaiting(IMEI, NOW.plusSeconds(5))));
  }

  @Test
  void resultsReadBeforeTheirCommandAreRemembered() {
    queue.onResult(result("done", CommandResultStatus.COMMAND_RESULT_STATUS_RESPONDED, NOW));
    queue.onCommand(command("done", NOW), NOW);
    assertEquals(0, queue.size());

    queue.onResult(result("sent", CommandResultStatus.COMMAND_RESULT_STATUS_SENT, NOW));
    queue.onCommand(command("sent", NOW), NOW.plusSeconds(1));
    assertNull(queue.claim(IMEI, NOW.plusSeconds(1)));
    assertNotNull(queue.takeAwaiting(IMEI, NOW.plusSeconds(2)));
    assertEquals(List.of(), notified);
  }

  @Test
  void failedResultRemovesTheCommand() {
    queue.onCommand(command("c1", NOW), NOW);
    queue.onResult(result("c1", CommandResultStatus.COMMAND_RESULT_STATUS_FAILED, NOW));
    assertEquals(0, queue.size());
  }

  @Test
  void pruneDropsExpiredButNotInFlight() {
    queue.onCommand(command("c1", NOW), NOW);
    queue.prune(NOW.plus(Duration.ofHours(25)));
    assertEquals(0, queue.size());

    queue.onCommand(command("c2", NOW), NOW);
    queue.claim(IMEI, NOW);
    queue.prune(NOW.plus(Duration.ofHours(25)));
    assertEquals(1, queue.size(), "SENDING-ийг Kafka-гийн хариу шийднэ");
  }
}
