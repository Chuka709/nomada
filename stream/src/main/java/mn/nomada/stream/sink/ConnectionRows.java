package mn.nomada.stream.sink;

import com.fasterxml.jackson.core.JsonGenerator;
import com.google.protobuf.InvalidProtocolBufferException;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Locale;
import mn.nomada.schemas.device.v1.ConnectionCloseReason;
import mn.nomada.schemas.device.v1.DeviceConnection;
import mn.nomada.stream.Records;
import mn.nomada.stream.dlq.Dlq;
import mn.nomada.stream.sink.RowFormat.Rejection;
import org.jspecify.annotations.Nullable;

/**
 * {@code device.connections} → {@code device_connections} (ADR-0046, M08 «Холболтын түүх»). Нэг
 * холболтын {@code sequence} хамгийн их мөр үлдэнэ.
 */
public final class ConnectionRows implements RowFormat<DeviceConnection> {

  private static final String REASON_PREFIX = "CONNECTION_CLOSE_REASON_";

  @Override
  public String table() {
    return "device_connections";
  }

  @Override
  public DeviceConnection parse(byte[] value) throws InvalidProtocolBufferException {
    return DeviceConnection.parseFrom(value);
  }

  @Override
  public @Nullable Rejection invalid(DeviceConnection c) {
    if (!RawPacketRows.uuid(c.getTenantId())
        || !RawPacketRows.uuid(c.getUnitId())
        || !RawPacketRows.uuid(c.getConnectionId())) {
      return new Rejection(Dlq.Reason.INVALID_ID, "tenant/unit/connection ID UUID биш");
    }
    if (!c.hasConnectedAt() || !c.hasLastSeenAt()) {
      return new Rejection(Dlq.Reason.INVALID, "connected_at/last_seen_at алга");
    }
    return null;
  }

  @Override
  public void write(DeviceConnection c, OutputStream out) throws IOException {
    try (JsonGenerator g = RawPacketRows.generator(out)) {
      g.writeStartObject();
      g.writeStringField("tenant_id", c.getTenantId());
      g.writeStringField("unit_id", c.getUnitId());
      g.writeStringField("connected_at", RawPacketRows.time(Records.instant(c.getConnectedAt())));
      g.writeStringField("connection_id", c.getConnectionId());
      g.writeStringField("last_seen_at", RawPacketRows.time(Records.instant(c.getLastSeenAt())));
      if (c.hasDisconnectedAt()) {
        g.writeStringField(
            "disconnected_at", RawPacketRows.time(Records.instant(c.getDisconnectedAt())));
        g.writeStringField("close_reason", reason(c.getCloseReason()));
      }
      g.writeNumberField("messages", Integer.toUnsignedLong(c.getMessages()));
      g.writeNumberField("records", Integer.toUnsignedLong(c.getRecords()));
      g.writeNumberField("sequence", Integer.toUnsignedLong(c.getSequence()));
      g.writeStringField("device_identifier", c.getDeviceIdentifier());
      g.writeStringField("protocol", c.getProtocol());
      g.writeStringField("gateway_instance", c.getGatewayInstance());
      g.writeStringField("site", c.getSite());
      g.writeStringField("remote_address", c.getRemoteAddress());
      g.writeEndObject();
    }
    out.write('\n');
  }

  static String reason(ConnectionCloseReason reason) {
    String name = reason.name();
    return (name.startsWith(REASON_PREFIX) ? name.substring(REASON_PREFIX.length()) : name)
        .toLowerCase(Locale.ROOT);
  }

  @Override
  public String describe(DeviceConnection c) {
    return "unit=" + c.getUnitId() + " connection=" + c.getConnectionId();
  }
}
