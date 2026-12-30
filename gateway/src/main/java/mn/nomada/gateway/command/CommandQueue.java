package mn.nomada.gateway.command;

import com.google.protobuf.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import mn.nomada.schemas.device.v1.CommandResultStatus;
import mn.nomada.schemas.device.v1.DeviceCommand;
import mn.nomada.schemas.device.v1.DeviceCommandResult;
import org.jspecify.annotations.Nullable;

/**
 * Gateway-ийн instance бүрийн командын санах ой (ADR-0015): төхөөрөмж бүрт нэг идэвхтэй команд.
 * {@link CommandLoader} {@code device.commands} ба {@code device.command.results}-ийг уншиж
 * шинэчилнэ; холболтын event loop илгээхдээ {@link #claim}, хариу ирэхэд {@link #takeAwaiting}.
 * Төлөв: {@code QUEUED → SENDING} (Kafka-д SENT бичиж байна) {@code → AWAITING} (хариу хүлээж
 * байна, {@link #RESPONSE_WINDOW}). Thread-safe: төхөөрөмж бүрийн шилжилт {@code compute}-оор.
 */
public final class CommandQueue {

  /** Илгээсний дараа хариуг энэ командынх гэж тооцох хугацаа (ADR-0015, API-ийн цонхтой ижил). */
  public static final Duration RESPONSE_WINDOW = Duration.ofMinutes(5);

  /** Үр дүнг санах хугацаа: topic-уудын retention (7 хоног) + нөөц. */
  static final Duration OUTCOME_TTL = Duration.ofDays(8);

  /** Шинэ команд дараалалд орсон (loader-ийн урсгалаас дуудагдана — блоклохгүй). */
  @FunctionalInterface
  public interface Listener {
    void queued(String identifier);
  }

  enum State {
    QUEUED,
    SENDING,
    AWAITING
  }

  /**
   * @param deadline QUEUED/SENDING: {@code expires_at}; AWAITING: хариу хүлээх эцсийн хугацаа
   */
  record Entry(DeviceCommand command, State state, Instant deadline) {}

  /** Командын мэдэгдсэн үр дүн: дууссан (хариу, алдаа, цуцалсан) эсвэл илгээсэн цаг. */
  private record Outcome(boolean finished, Instant at) {}

  private final ConcurrentHashMap<String, Entry> byDevice = new ConcurrentHashMap<>();

  /**
   * command_id → үр дүн. Topic хоорондын дараалал баталгаагүй (үр дүн командаасаа өмнө уншигдаж
   * болно) тул командыг дараалалд оруулахын өмнө шалгана.
   */
  private final ConcurrentHashMap<String, Outcome> outcomes = new ConcurrentHashMap<>();

  private volatile Listener listener = identifier -> {};

  public void setListener(Listener listener) {
    this.listener = listener;
  }

  /** {@code device.commands}-ийн мессеж. Давхар хүргэлт (outbox relay at-least-once) аюулгүй. */
  public void onCommand(DeviceCommand command, Instant now) {
    String identifier = command.getDeviceIdentifier();
    String commandId = command.getCommandId();
    if (identifier.isEmpty() || commandId.isEmpty()) {
      return;
    }
    if (command.getCancelled()) {
      outcomes.put(commandId, new Outcome(true, now));
      // Илгээж эхэлсэн бол хэтэрхий оройтсон — SENT/RESPONDED-ийг stream PostgreSQL-д шийднэ.
      byDevice.computeIfPresent(
          identifier, (k, e) -> isSame(e, commandId) && e.state() == State.QUEUED ? null : e);
      return;
    }
    Instant expires = toInstant(command.getExpiresAt());
    if (!expires.isAfter(now)) {
      return;
    }
    Outcome outcome = outcomes.get(commandId);
    Entry fresh;
    if (outcome == null) {
      fresh = new Entry(command, State.QUEUED, expires);
    } else if (outcome.finished()) {
      return;
    } else {
      // Өөр instance (эсвэл энэ instance дахин асахаас өмнө) илгээсэн — зөвхөн хариуг хүлээнэ.
      Instant deadline = outcome.at().plus(RESPONSE_WINDOW);
      if (!deadline.isAfter(now)) {
        return;
      }
      fresh = new Entry(command, State.AWAITING, deadline);
    }
    AtomicBoolean stored = new AtomicBoolean();
    byDevice.compute(
        identifier,
        (k, old) -> {
          if (!replaces(command, old)) {
            return old;
          }
          stored.set(true);
          return fresh;
        });
    if (stored.get() && fresh.state() == State.QUEUED) {
      listener.queued(identifier);
    }
  }

  /**
   * Шинэ команд хуучныг орлох эсэх: илгээж байгааг хэзээ ч, ижил командыг (давхар хүргэлт) ч
   * орлохгүй; эс бөгөөс шинээр үүссэн нь (API төхөөрөмж бүрт нэг идэвхтэй командыг баталгаажуулна).
   */
  private static boolean replaces(DeviceCommand command, @Nullable Entry old) {
    if (old == null) {
      return true;
    }
    if (old.state() == State.SENDING || isSame(old, command.getCommandId())) {
      return false;
    }
    return toInstant(command.getCreatedAt()).isAfter(toInstant(old.command().getCreatedAt()));
  }

  /** {@code device.command.results}-ийн мессеж (өөрийн бичсэнийг ч уншина). */
  public void onResult(DeviceCommandResult result) {
    String commandId = result.getCommandId();
    CommandResultStatus status = result.getStatus();
    Instant at = toInstant(result.getAt());
    switch (status) {
      case COMMAND_RESULT_STATUS_SENT ->
          outcomes.merge(commandId, new Outcome(false, at), (a, b) -> a.finished() ? a : b);
      case COMMAND_RESULT_STATUS_RESPONDED, COMMAND_RESULT_STATUS_FAILED ->
          outcomes.put(commandId, new Outcome(true, at));
      default -> {
        return;
      }
    }
    byDevice.computeIfPresent(
        result.getDeviceIdentifier(),
        (k, e) -> {
          if (!isSame(e, commandId)) {
            return e;
          }
          if (status != CommandResultStatus.COMMAND_RESULT_STATUS_SENT) {
            return null;
          }
          // Өөр instance илгээсэн: энд дахин илгээхгүй, харин төхөөрөмж энд хариулж болно.
          return e.state() == State.QUEUED
              ? new Entry(e.command(), State.AWAITING, at.plus(RESPONSE_WINDOW))
              : e;
        });
  }

  /**
   * Илгээхээр авна ({@code QUEUED → SENDING}). Хүлээгдэж буй, хугацаа нь дуусаагүй команд алга бол
   * null.
   */
  public @Nullable DeviceCommand claim(String identifier, Instant now) {
    AtomicReference<@Nullable DeviceCommand> claimed = new AtomicReference<>();
    byDevice.computeIfPresent(
        identifier,
        (k, e) -> {
          if (e.state() != State.QUEUED) {
            return e;
          }
          if (!e.deadline().isAfter(now)) {
            return null;
          }
          claimed.set(e.command());
          return new Entry(e.command(), State.SENDING, e.deadline());
        });
    return claimed.get();
  }

  /** SENT Kafka-д бичигдлээ: хариуг хүлээнэ ({@code SENDING → AWAITING}). */
  public void sent(String identifier, String commandId, Instant now) {
    byDevice.computeIfPresent(
        identifier,
        (k, e) ->
            isSame(e, commandId) && e.state() == State.SENDING
                ? new Entry(e.command(), State.AWAITING, now.plus(RESPONSE_WINDOW))
                : e);
  }

  /**
   * SENT-ийг Kafka-д бичиж чадсангүй: дараагийн фреймд дахин оролдоно ({@code SENDING → QUEUED}).
   */
  public void release(String identifier, String commandId) {
    byDevice.computeIfPresent(
        identifier,
        (k, e) ->
            isSame(e, commandId) && e.state() == State.SENDING
                ? new Entry(e.command(), State.QUEUED, e.deadline())
                : e);
  }

  /** Дууссан (алдаа): санах ойгоос хасна. */
  public void finish(String identifier, String commandId, Instant now) {
    outcomes.put(commandId, new Outcome(true, now));
    byDevice.computeIfPresent(identifier, (k, e) -> isSame(e, commandId) ? null : e);
  }

  /** Хариу ирлээ: хүлээж буй командыг (цонхондоо бол) буцааж хасна. Ингэснээр нэг л удаа. */
  public @Nullable DeviceCommand takeAwaiting(String identifier, Instant now) {
    AtomicReference<@Nullable DeviceCommand> taken = new AtomicReference<>();
    byDevice.computeIfPresent(
        identifier,
        (k, e) -> {
          if (e.state() != State.AWAITING) {
            return e;
          }
          if (e.deadline().isAfter(now)) {
            taken.set(e.command());
            outcomes.put(e.command().getCommandId(), new Outcome(true, now));
          }
          return null;
        });
    return taken.get();
  }

  /** Илгээж байгаа эсвэл хариуг нь хүлээж байгаа команд бий эсэх. */
  public boolean inProgress(String identifier, Instant now) {
    Entry e = byDevice.get(identifier);
    return e != null && e.state() != State.QUEUED && e.deadline().isAfter(now);
  }

  /** Хугацаа нь дууссан команд, хуучин үр дүнг хаяна (loader минут тутам). */
  public void prune(Instant now) {
    byDevice
        .entrySet()
        .removeIf(
            e -> e.getValue().state() != State.SENDING && !e.getValue().deadline().isAfter(now));
    Instant oldest = now.minus(OUTCOME_TTL);
    outcomes.values().removeIf(o -> o.at().isBefore(oldest));
  }

  /** Санах ойд байгаа команд (метрик, тест). */
  public int size() {
    return byDevice.size();
  }

  @Nullable Entry entry(String identifier) {
    return byDevice.get(identifier);
  }

  private static boolean isSame(Entry entry, String commandId) {
    return entry.command().getCommandId().equals(commandId);
  }

  static Instant toInstant(Timestamp timestamp) {
    return Instant.ofEpochSecond(timestamp.getSeconds(), timestamp.getNanos());
  }
}
