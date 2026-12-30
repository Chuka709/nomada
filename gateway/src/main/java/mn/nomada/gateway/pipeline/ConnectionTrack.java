package mn.nomada.gateway.pipeline;

import io.netty.channel.Channel;
import io.netty.util.AttributeKey;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import mn.nomada.gateway.Ids;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.kafka.LogSink;
import mn.nomada.gateway.registry.RegisteredDevice;
import mn.nomada.schemas.device.v1.ConnectionCloseReason;
import org.jspecify.annotations.Nullable;

/**
 * Нэг сокетын холболтын түүх (ADR-0046): бүртгэлтэй төхөөрөмж танигдахад нэг, {@link #REFRESH}
 * тутам, хаагдахад нэг бичлэг. Бүх төлөв нь холболтын event loop дээр; ACK-ийг хүлээлгэхгүй.
 */
public final class ConnectionTrack {

  /** Нээлттэй холболтын мэдээг шинэчлэх давтамж. Gateway гэнэт унавал төгсгөлийг үүнээс мэднэ. */
  static final Duration REFRESH = Duration.ofMinutes(10);

  private static final AttributeKey<ConnectionCloseReason> CLOSE_REASON =
      AttributeKey.valueOf("nomada.close_reason");

  private final String protocol;
  private final Messages messages;
  private final LogSink log;
  private final Instant accepted;
  private final String remoteAddress;

  private @Nullable RegisteredDevice device;
  private String connectionId = "";
  private Instant connectedAt;
  private Instant lastSeenAt;
  private Instant reportedAt;
  private int sequence;
  private int frames;
  private int records;

  ConnectionTrack(
      String protocol, Messages messages, LogSink log, Instant accepted, String remoteAddress) {
    this.protocol = protocol;
    this.messages = messages;
    this.log = log;
    this.accepted = accepted.truncatedTo(ChronoUnit.MILLIS);
    this.remoteAddress = remoteAddress;
    this.connectedAt = this.accepted;
    this.lastSeenAt = this.accepted;
    this.reportedAt = this.accepted;
  }

  /**
   * Хаах шалтгаан. Анхныхыг нь үлдээнэ: дараагийнх нь ихэвчлэн түүний үр дагавар. Хэлээгүй бол
   * нөгөө тал хаасан гэсэн үг.
   */
  public static void closing(Channel channel, ConnectionCloseReason reason) {
    channel.attr(CLOSE_REASON).setIfAbsent(reason);
  }

  /** Бүртгэлтэй, идэвхтэй төхөөрөмжөөс фрейм ирлээ. */
  void frame(RegisteredDevice current, int decoded, Instant now) {
    RegisteredDevice known = device;
    boolean moved =
        known != null
            && !(known.identifier().equals(current.identifier())
                && known.unitId().equals(current.unitId())
                && known.tenantId().equals(current.tenantId()));
    if (known != null && moved) {
      report(known, now, ConnectionCloseReason.CONNECTION_CLOSE_REASON_REASSIGNED);
    }
    if (known == null || moved) {
      connectionId = Ids.uuidV7(now.toEpochMilli()).toString();
      connectedAt = moved ? now.truncatedTo(ChronoUnit.MILLIS) : accepted;
      sequence = 0;
      frames = 0;
      records = 0;
    }
    device = current;
    lastSeenAt = now;
    frames++;
    records += decoded;
    if (sequence == 0 || !now.isBefore(reportedAt.plus(REFRESH))) {
      report(current, now, null);
    }
  }

  void closed(Channel channel, Instant now) {
    RegisteredDevice known = device;
    if (known == null) {
      return;
    }
    device = null;
    ConnectionCloseReason reason = channel.attr(CLOSE_REASON).get();
    report(
        known,
        now,
        reason != null ? reason : ConnectionCloseReason.CONNECTION_CLOSE_REASON_DEVICE_CLOSED);
  }

  private void report(RegisteredDevice d, Instant now, @Nullable ConnectionCloseReason reason) {
    sequence++;
    reportedAt = now;
    var event =
        messages
            .connection(d)
            .setConnectionId(connectionId)
            .setProtocol(protocol)
            .setConnectedAt(Messages.timestamp(connectedAt))
            .setLastSeenAt(Messages.timestamp(lastSeenAt))
            .setMessages(frames)
            .setRecords(records)
            .setSequence(sequence)
            .setRemoteAddress(remoteAddress);
    if (reason != null) {
      event.setDisconnectedAt(Messages.timestamp(now)).setCloseReason(reason);
    }
    log.offer(Topics.DEVICE_CONNECTIONS, d.unitId(), event.build().toByteArray());
  }
}
