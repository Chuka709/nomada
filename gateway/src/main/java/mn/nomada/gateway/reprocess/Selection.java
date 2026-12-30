package mn.nomada.gateway.reprocess;

import java.time.Instant;
import java.util.Set;
import mn.nomada.gateway.protocol.Protocols;
import mn.nomada.schemas.telemetry.v1.RawPacket;
import mn.nomada.schemas.telemetry.v1.UndecodedPacket;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.jspecify.annotations.Nullable;

/** Аль пакетыг дахин задлах вэ (ADR-0044). Kafka-гүй цэвэр логик. */
final class Selection {

  /**
   * Дахин задлах шалтгаанууд. Бусад нь биш: танигдаагүй, идэвхгүй төхөөрөмжийн өгөгдөл хэнийх
   * болохыг тэр үед мэдээгүй; CRC буруу пакетад ACK өгдөггүй тул төхөөрөмж өөрөө дахин илгээнэ.
   */
  static final Set<UndecodedReason> REASONS =
      Set.of(
          UndecodedReason.UNDECODED_REASON_PARSE_ERROR,
          UndecodedReason.UNDECODED_REASON_INVALID_VALUE,
          UndecodedReason.UNDECODED_REASON_UNSUPPORTED_FORMAT);

  /** Шүүлтүүр; {@code null} = бүгд. Цаг нь хүлээн авсан цаг, [since, until). */
  record Filter(
      @Nullable String protocol,
      @Nullable String identifier,
      @Nullable Instant since,
      @Nullable Instant until) {

    boolean matches(RawPacket raw) {
      Instant at =
          Instant.ofEpochSecond(raw.getReceivedAt().getSeconds(), raw.getReceivedAt().getNanos());
      return (protocol == null || protocol.equals(raw.getProtocol()))
          && (identifier == null || identifier.equals(raw.getDeviceIdentifier()))
          && (since == null || !at.isBefore(since))
          && (until == null || at.isBefore(until));
    }
  }

  enum Verdict {
    TAKE(""),
    OTHER("дахин задлах шалтгаан биш, эсвэл шүүлтүүрт таараагүй"),
    NO_OWNER("эзэн нь тодорхойгүй"),
    TENANT_GONE("байгууллага нь бүртгэлд алга"),
    NO_BYTES("байт нь хадгалагдаагүй (фреймийн хил эвдэрсэн)"),
    NO_DECODER("протокол дэмжигдэхгүй");

    final String text;

    Verdict(String text) {
      this.text = text;
    }
  }

  private Selection() {}

  /**
   * @param tenants бүртгэлтэй төхөөрөмжтэй байгууллагууд: устгасан байгууллагын өгөгдлийг
   *     сэргээхгүй
   */
  static Verdict of(UndecodedPacket packet, Filter filter, Set<String> tenants) {
    RawPacket raw = packet.getRaw();
    if (!REASONS.contains(packet.getReason()) || !filter.matches(raw)) {
      return Verdict.OTHER;
    }
    if (raw.getTenantId().isEmpty()
        || raw.getUnitId().isEmpty()
        || raw.getDeviceIdentifier().isEmpty()) {
      return Verdict.NO_OWNER;
    }
    if (!tenants.contains(raw.getTenantId())) {
      return Verdict.TENANT_GONE;
    }
    if (raw.getPayload().isEmpty()) {
      return Verdict.NO_BYTES;
    }
    return Protocols.byName().containsKey(raw.getProtocol()) ? Verdict.TAKE : Verdict.NO_DECODER;
  }
}
