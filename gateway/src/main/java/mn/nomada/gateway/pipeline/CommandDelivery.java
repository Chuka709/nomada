package mn.nomada.gateway.pipeline;

import io.netty.channel.Channel;
import io.netty.util.AttributeKey;
import io.netty.util.ReferenceCountUtil;
import java.time.Instant;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.RejectedExecutionException;
import mn.nomada.gateway.Stats;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.command.CommandQueue;
import mn.nomada.gateway.kafka.RecordSink;
import mn.nomada.gateway.protocol.ProtocolSpec;
import mn.nomada.schemas.device.v1.CommandResultStatus;
import mn.nomada.schemas.device.v1.DeviceCommand;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * GPRS командыг энэ instance-д холбогдсон төхөөрөмж рүү илгээнэ (ADR-0015). Төхөөрөмжийн фрейм
 * бүрийн дараа ({@link FrameGate}) эсвэл шинэ команд ирэхэд ({@link CommandQueue.Listener})
 * холболтын event loop дээр: {@link CommandQueue#claim} → кодлох → Kafka-д {@code SENT} ({@code
 * acks=all}) → дараа нь л сокет руу. Kafka алдаа өгвөл илгээхгүй (дахин оролдоно) — давхар
 * илгээлтээс хамгаална.
 */
public final class CommandDelivery implements CommandQueue.Listener {

  private static final Logger LOG = LoggerFactory.getLogger(CommandDelivery.class);

  /** Холболтод бүртгэгдсэн төхөөрөмжийн identifier. */
  private static final AttributeKey<String> ATTACHED =
      AttributeKey.valueOf("nomada.command.identifier");

  /** PostgreSQL {@code device_commands.response/error}-ийн дээд хэмжээ (20261218000100). */
  static final int MAX_RESPONSE_BYTES = 4096;

  static final int MAX_ERROR_BYTES = 500;

  private record Connection(Channel channel, ProtocolSpec spec) {}

  private final ConcurrentHashMap<String, Connection> connections = new ConcurrentHashMap<>();
  private final CommandQueue queue;
  private final RecordSink sink;
  private final Messages messages;
  private final Stats stats;

  public CommandDelivery(CommandQueue queue, RecordSink sink, Messages messages, Stats stats) {
    this.queue = queue;
    this.sink = sink;
    this.messages = messages;
    this.stats = stats;
  }

  /** Бүртгэлтэй идэвхтэй төхөөрөмжийн фрейм боловсруулагдсаны дараа (event loop). */
  void online(Channel channel, ProtocolSpec spec, String identifier) {
    String previous = channel.attr(ATTACHED).getAndSet(identifier);
    if (!identifier.equals(previous)) {
      if (previous != null) {
        connections.computeIfPresent(previous, (k, c) -> c.channel().equals(channel) ? null : c);
      }
      connections.put(identifier, new Connection(channel, spec));
    }
    trySend(channel, spec, identifier);
  }

  /** Холболт хаагдсан (event loop). */
  void offline(Channel channel) {
    String identifier = channel.attr(ATTACHED).getAndSet(null);
    if (identifier != null) {
      connections.computeIfPresent(identifier, (k, c) -> c.channel().equals(channel) ? null : c);
    }
  }

  /** Энэ төхөөрөмжийн илгээсэн командын хариу хараахан ирээгүй эсэх. */
  boolean inProgress(String identifier) {
    return queue.inProgress(identifier, Instant.now());
  }

  @Override
  public void queued(String identifier) {
    Connection connection = connections.get(identifier);
    if (connection == null) {
      return; // энд холбогдоогүй — холбогдмогц online() илгээнэ
    }
    Channel channel = connection.channel();
    try {
      channel.eventLoop().execute(() -> trySend(channel, connection.spec(), identifier));
    } catch (RejectedExecutionException e) {
      LOG.debug("event loop унтарсан, командыг дараагийн холболтод");
    }
  }

  private void trySend(Channel channel, ProtocolSpec spec, String identifier) {
    if (!channel.isActive() || !identifier.equals(channel.attr(ATTACHED).get())) {
      return;
    }
    DeviceCommand command = queue.claim(identifier, Instant.now());
    if (command == null) {
      return;
    }
    Object encoded;
    try {
      encoded = encode(spec, command);
    } catch (RuntimeException e) {
      fail(identifier, command, "кодлох алдаа: " + e);
      return;
    }
    if (encoded == null) {
      fail(
          identifier,
          command,
          "протокол "
              + spec.getName()
              + " «"
              + command.getProtocol()
              + "/"
              + command.getType()
              + "» командыг илгээж чадахгүй");
      return;
    }
    byte[] sent =
        messages
            .commandResult(command, CommandResultStatus.COMMAND_RESULT_STATUS_SENT, "", "")
            .toByteArray();
    try {
      sink.send(Topics.DEVICE_COMMAND_RESULTS, identifier, sent)
          .whenComplete((ignored, error) -> {
            try {
              channel
                  .eventLoop()
                  .execute(() -> afterSent(channel, identifier, command, encoded, error));
            } catch (RejectedExecutionException e) {
              ReferenceCountUtil.release(encoded);
              queue.release(identifier, command.getCommandId());
            }
          });
    } catch (RuntimeException e) {
      afterSent(channel, identifier, command, encoded, e);
    }
  }

  private static @Nullable Object encode(ProtocolSpec spec, DeviceCommand command) {
    if (!command.getProtocol().equals(spec.getName()) || !command.getType().equals("custom")) {
      return null;
    }
    return spec.encodeCommand(command.getText());
  }

  private void afterSent(
      Channel channel,
      String identifier,
      DeviceCommand command,
      Object encoded,
      @Nullable Throwable error) {
    String commandId = command.getCommandId();
    if (error != null) {
      ReferenceCountUtil.release(encoded);
      queue.release(identifier, commandId);
      stats.kafkaFailures.increment();
      LOG.warn(
          "{}: команд {}-ийн SENT-ийг Kafka-д бичиж чадсангүй — дараагийн фреймд дахин: {}",
          identifier,
          commandId,
          error.toString());
      return;
    }
    queue.sent(identifier, commandId, Instant.now());
    stats.commandsSent.increment();
    LOG.info("{}: команд {} ({}) илгээв", identifier, commandId, command.getText());
    // FrameGate фреймийн ACK хүлээгдэж байвал тэдгээрийн дараа (дарааллаар) явуулна.
    channel
        .writeAndFlush(encoded)
        .addListener(future -> {
          if (!future.isSuccess()) {
            fail(identifier, command, "сокет руу бичиж чадсангүй: " + future.cause());
          }
        });
  }

  /** Хүлээж буй командын хариу ({@code result} атрибут) бол RESPONDED мессеж, эс бөгөөс null. */
  byte @Nullable [] response(String identifier, String text) {
    DeviceCommand command = queue.takeAwaiting(identifier, Instant.now());
    if (command == null) {
      return null;
    }
    stats.commandsResponded.increment();
    return messages
        .commandResult(command, CommandResultStatus.COMMAND_RESULT_STATUS_RESPONDED, text, "")
        .toByteArray();
  }

  private void fail(String identifier, DeviceCommand command, String reason) {
    queue.finish(identifier, command.getCommandId(), Instant.now());
    stats.commandsFailed.increment();
    LOG.warn("{}: команд {} — {}", identifier, command.getCommandId(), reason);
    byte[] failed =
        messages
            .commandResult(command, CommandResultStatus.COMMAND_RESULT_STATUS_FAILED, "", reason)
            .toByteArray();
    try {
      sink.send(Topics.DEVICE_COMMAND_RESULTS, identifier, failed)
          .whenComplete((ignored, error) -> {
            if (error != null) {
              LOG.warn(
                  "команд {}-ийн FAILED-ийг бичиж чадсангүй: {}",
                  command.getCommandId(),
                  error.toString());
            }
          });
    } catch (RuntimeException e) {
      LOG.warn(
          "команд {}-ийн FAILED-ийг бичиж чадсангүй: {}", command.getCommandId(), e.toString());
    }
  }
}
