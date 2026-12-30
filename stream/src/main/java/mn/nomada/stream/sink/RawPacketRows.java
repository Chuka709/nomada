package mn.nomada.stream.sink;

import com.fasterxml.jackson.core.JsonFactory;
import com.fasterxml.jackson.core.JsonGenerator;
import com.google.protobuf.InvalidProtocolBufferException;
import java.io.IOException;
import java.io.OutputStream;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.HexFormat;
import java.util.Locale;
import java.util.UUID;
import mn.nomada.schemas.telemetry.v1.RawPacket;
import mn.nomada.schemas.telemetry.v1.Transport;
import mn.nomada.schemas.telemetry.v1.UndecodedPacket;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import mn.nomada.stream.Records;
import mn.nomada.stream.dlq.Dlq;
import mn.nomada.stream.sink.RowFormat.Rejection;
import org.jspecify.annotations.Nullable;

/**
 * {@code raw.packets} → {@code raw_packets}, {@code raw.undecoded} → {@code undecoded_packets}
 * (db/clickhouse/migrations/20261216000100_raw_packets.sql). Хоёулаа 30 хоног (M08).
 */
public final class RawPacketRows {

  static final String ZERO_UUID = "00000000-0000-0000-0000-000000000000";

  private static final DateTimeFormatter TIME =
      DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss.SSS").withZone(ZoneOffset.UTC);
  private static final JsonFactory JSON = new JsonFactory();
  private static final HexFormat HEX = HexFormat.of().withUpperCase();

  /** Нэг мөрийн {@code detail}-ийн дээд хэмжээ (proto: ≤ 1 KB). */
  static final int MAX_DETAIL = 1024;

  /**
   * Нэг пакетын дээд хэмжээ: үүнээс урт бол (hex 2×) мөрийг DLQ-д — ClickHouse-ийн мөр асар том
   * болно.
   */
  static final int MAX_PAYLOAD_BYTES = 64 * 1024;

  private RawPacketRows() {}

  /** {@code raw.packets} → {@code raw_packets}. */
  public static final RowFormat<RawPacket> RAW =
      new RowFormat<>() {
        @Override
        public String table() {
          return "raw_packets";
        }

        @Override
        public RawPacket parse(byte[] value) throws InvalidProtocolBufferException {
          return RawPacket.parseFrom(value);
        }

        @Override
        public @Nullable Rejection invalid(RawPacket p) {
          if (!uuid(p.getTenantId()) || !uuid(p.getUnitId())) {
            return new Rejection(Dlq.Reason.INVALID_ID, "tenant/unit ID UUID биш");
          }
          return invalidPacket(p);
        }

        @Override
        public void write(RawPacket p, OutputStream out) throws IOException {
          try (JsonGenerator g = generator(out)) {
            g.writeStartObject();
            g.writeStringField("tenant_id", p.getTenantId());
            g.writeStringField("unit_id", p.getUnitId());
            writePacket(g, p);
            g.writeEndObject();
          }
          out.write('\n');
        }

        @Override
        public String describe(RawPacket p) {
          return "unit=" + p.getUnitId() + " packet=" + p.getPacketId();
        }
      };

  /** {@code raw.undecoded} → {@code undecoded_packets}. */
  public static final RowFormat<UndecodedPacket> UNDECODED =
      new RowFormat<>() {
        @Override
        public String table() {
          return "undecoded_packets";
        }

        @Override
        public UndecodedPacket parse(byte[] value) throws InvalidProtocolBufferException {
          return UndecodedPacket.parseFrom(value);
        }

        @Override
        public @Nullable Rejection invalid(UndecodedPacket u) {
          RawPacket p = u.getRaw();
          // Танигдаагүй төхөөрөмжид tenant/unit хоосон (тэг UUID болгоно); бөглөсөн бол UUID байх
          // ёстой.
          if (!emptyOrUuid(p.getTenantId()) || !emptyOrUuid(p.getUnitId())) {
            return new Rejection(Dlq.Reason.INVALID_ID, "tenant/unit ID UUID биш");
          }
          return invalidPacket(p);
        }

        @Override
        public void write(UndecodedPacket u, OutputStream out) throws IOException {
          RawPacket p = u.getRaw();
          try (JsonGenerator g = generator(out)) {
            g.writeStartObject();
            g.writeStringField("tenant_id", orZero(p.getTenantId()));
            g.writeStringField("unit_id", orZero(p.getUnitId()));
            g.writeStringField("reason", reason(u.getReason()));
            String detail = u.getDetail();
            g.writeStringField(
                "detail", detail.length() > MAX_DETAIL ? detail.substring(0, MAX_DETAIL) : detail);
            g.writeStringField("decoder_version", u.getDecoderVersion());
            g.writeStringField(
                "failed_at",
                TIME.format(
                    u.hasFailedAt()
                        ? Records.instant(u.getFailedAt())
                        : Records.instant(p.getReceivedAt())));
            if (u.hasResolvedAt()) {
              g.writeStringField("resolved_at", TIME.format(Records.instant(u.getResolvedAt())));
            }
            writePacket(g, p);
            g.writeEndObject();
          }
          out.write('\n');
        }

        @Override
        public String describe(UndecodedPacket u) {
          return "device="
              + u.getRaw().getDeviceIdentifier()
              + " packet="
              + u.getRaw().getPacketId();
        }
      };

  /** Хоёр хүснэгтийн нийтлэг шалгалт: packet_id, хүлээн авсан цаг, хэмжээ. */
  private static @Nullable Rejection invalidPacket(RawPacket p) {
    if (!uuid(p.getPacketId())) {
      return new Rejection(Dlq.Reason.INVALID_ID, "packet ID UUID биш");
    }
    if (!p.hasReceivedAt()) {
      return new Rejection(Dlq.Reason.INVALID, "received_at алга");
    }
    if (p.getPayload().size() > MAX_PAYLOAD_BYTES) {
      return new Rejection(
          Dlq.Reason.INVALID, "payload " + p.getPayload().size() + " байт > " + MAX_PAYLOAD_BYTES);
    }
    return null;
  }

  private static void writePacket(JsonGenerator g, RawPacket p) throws IOException {
    g.writeStringField("received_at", TIME.format(Records.instant(p.getReceivedAt())));
    g.writeStringField("packet_id", p.getPacketId());
    g.writeStringField("device_identifier", p.getDeviceIdentifier());
    g.writeStringField("protocol", p.getProtocol());
    g.writeStringField("transport", transport(p.getTransport()));
    g.writeStringField("payload_hex", HEX.formatHex(p.getPayload().toByteArray()));
    g.writeStringField("gateway_instance", p.getGatewayInstance());
    g.writeStringField("site", p.getSite());
    g.writeStringField("remote_address", p.getRemoteAddress());
    g.writeStringField("trace_id", p.getTraceId());
  }

  static String time(Instant instant) {
    return TIME.format(instant);
  }

  static JsonGenerator generator(OutputStream out) throws IOException {
    JsonGenerator g = JSON.createGenerator(out);
    g.configure(JsonGenerator.Feature.AUTO_CLOSE_TARGET, false);
    return g;
  }

  static String reason(UndecodedReason r) {
    return strip(r.name(), "UNDECODED_REASON_");
  }

  static String transport(Transport t) {
    return strip(t.name(), "TRANSPORT_");
  }

  private static String strip(String name, String prefix) {
    return (name.startsWith(prefix) ? name.substring(prefix.length()) : name)
        .toLowerCase(Locale.ROOT);
  }

  private static String orZero(String id) {
    return id.isEmpty() ? ZERO_UUID : id;
  }

  private static boolean emptyOrUuid(String s) {
    return s.isEmpty() || uuid(s);
  }

  static boolean uuid(String s) {
    if (s.length() != 36) {
      return false;
    }
    try {
      UUID.fromString(s);
      return true;
    } catch (IllegalArgumentException e) {
      return false;
    }
  }
}
