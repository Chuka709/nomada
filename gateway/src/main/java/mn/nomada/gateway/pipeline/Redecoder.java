package mn.nomada.gateway.pipeline;

import com.google.protobuf.InvalidProtocolBufferException;
import io.netty.buffer.ByteBuf;
import io.netty.channel.embedded.EmbeddedChannel;
import io.netty.util.ReferenceCountUtil;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import mn.nomada.gateway.Stats;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.kafka.RecordSink;
import mn.nomada.gateway.protocol.ProtocolSpec;
import mn.nomada.gateway.registry.DeviceRegistry;
import mn.nomada.gateway.registry.RegisteredDevice;
import mn.nomada.schemas.device.v1.DeviceRegistryEntry;
import mn.nomada.schemas.telemetry.v1.RawPacket;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.schemas.telemetry.v1.UndecodedPacket;
import org.traccar.session.ConnectionManager;
import org.traccar.session.DeviceSession;

/**
 * Хадгалсан нэг пакетыг одоогийн decoder-оор дахин задална (ADR-0044). Бодит холболттой ижил {@link
 * FrameGate}-ээр дамжина; зөвхөн төхөөрөмж нь аль хэдийн нэвтэрсэн, Kafka нь санах ой.
 *
 * <p>Эзэмшигч нь пакетад бичигдсэн tenant, unit — одоогийн бүртгэл биш: төхөөрөмж өөр машинд
 * шилжсэн ч өгөгдөл нь тэр үеийн машинд үлдэнэ.
 */
public final class Redecoder {

  private final String decoderVersion;

  public Redecoder(String decoderVersion) {
    this.decoderVersion = decoderVersion;
  }

  /**
   * Нэг пакетын үр дүн.
   *
   * @param records {@code telemetry.decoded}-д бичих бичлэг (TelemetryRecord)
   * @param failures задраагүй хэвээр үлдсэн хэсэг бүрийн шалтгаан ({@link #failure})
   */
  public record Result(List<byte[]> records, Set<String> failures) {
    public Result {
      records = List.copyOf(records);
      failures = Set.copyOf(failures);
    }

    /** Бүгд задарсан: үлдсэн алдаагүй, ядаж нэг бичлэгтэй. */
    public boolean complete() {
      return failures.isEmpty() && !records.isEmpty();
    }
  }

  /** Нэг алдааны ялгах тэмдэг: дахин задлахад өөрчлөгдсөн эсэхийг мэдэхэд. */
  public static String failure(UndecodedPacket packet) {
    return packet.getReason().name() + ' ' + packet.getDetail();
  }

  public Result decode(ProtocolSpec spec, RawPacket raw) {
    String identifier = raw.getDeviceIdentifier();
    DeviceRegistry registry = new DeviceRegistry();
    registry.apply(
        identifier,
        DeviceRegistryEntry.newBuilder()
            .setDeviceIdentifier(identifier)
            .setTenantId(raw.getTenantId())
            .setUnitId(raw.getUnitId())
            .setProtocol(raw.getProtocol())
            .setActive(true)
            .build());
    Captured captured = new Captured();
    Instant started = Instant.now().truncatedTo(ChronoUnit.MILLIS);
    Messages messages = new Messages(raw.getSite(), raw.getGatewayInstance(), decoderVersion);
    EmbeddedChannel channel = new EmbeddedChannel();
    try {
      new ProtocolPipeline(registry, captured, messages, new Stats())
          .addTo(channel.pipeline(), spec);
      // Байт биш фрейм өгнө: хил нь анх тогтсон, frame decoder хэрэггүй.
      channel.pipeline().remove("frame");
      byte[] payload = raw.getPayload().toByteArray();
      RegisteredDevice device = registry.find(identifier);
      if (device == null) {
        throw new IllegalStateException("бүртгэл үүссэнгүй");
      }
      channel
          .attr(ConnectionManager.SESSION)
          .set(
              new DeviceSession(
                  device.internalId(), identifier, null, spec, channel, channel.remoteAddress()));
      spec.restore(channel, payload);
      channel.writeInbound(
          new Frame(
              payload,
              Messages.toInstant(raw.getReceivedAt()),
              System.nanoTime(),
              raw.getPacketId(),
              raw.getTraceId(),
              raw.getRemoteAddress()));
      channel.runPendingTasks();
    } finally {
      release(channel);
    }
    List<byte[]> records =
        captured.records.stream().map(r -> withReceivedTime(r, raw, started)).toList();
    return new Result(records, captured.failures);
  }

  /**
   * Цаггүй мессежид (Wialon {@code NA}, H02) decoder «одоо»-г тавьдаг. Шууд ирэхэд тэр нь хүлээн
   * авсан цаг байсан тул дахин задлахад ч хүлээн авсан цагийг тавина — өнөөдрийн цэг болгохгүй.
   */
  private static byte[] withReceivedTime(byte[] value, RawPacket raw, Instant started) {
    TelemetryRecord record;
    try {
      record = TelemetryRecord.parseFrom(value);
    } catch (InvalidProtocolBufferException e) {
      throw new IllegalStateException(e); // өөрсдийн дөнгөж бичсэн мессеж
    }
    Instant time = Messages.toInstant(record.getDeviceTime());
    if (time.isBefore(started) || time.isAfter(Instant.now())) {
      return value;
    }
    Instant received = Messages.toInstant(raw.getReceivedAt());
    return record.toBuilder()
        .setDeviceTime(Messages.timestamp(received.truncatedTo(ChronoUnit.MILLIS)))
        .setDeviceTimeStatus(Messages.timeStatus(received, received))
        .build()
        .toByteArray();
  }

  /** Decoder-ийн ACK-ийг хүлээж авах төхөөрөмж байхгүй. */
  private static void release(EmbeddedChannel channel) {
    Object reply;
    while ((reply = channel.readOutbound()) != null) {
      if (reply instanceof ByteBuf) {
        ReferenceCountUtil.release(reply);
      }
    }
    channel.finishAndReleaseAll();
  }

  private static final class Captured implements RecordSink {
    final List<byte[]> records = new ArrayList<>();
    final Set<String> failures = new HashSet<>();

    @Override
    public CompletableFuture<Void> send(String topic, String key, byte[] value) {
      if (topic.equals(Topics.TELEMETRY_DECODED)) {
        records.add(value);
      } else if (topic.equals(Topics.RAW_UNDECODED)) {
        try {
          failures.add(failure(UndecodedPacket.parseFrom(value)));
        } catch (InvalidProtocolBufferException e) {
          throw new IllegalStateException(e);
        }
      }
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public void close() {}
  }
}
