package mn.nomada.stream.sink;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.google.protobuf.ByteString;
import com.google.protobuf.Timestamp;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import mn.nomada.schemas.telemetry.v1.RawPacket;
import mn.nomada.schemas.telemetry.v1.Transport;
import mn.nomada.schemas.telemetry.v1.UndecodedPacket;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import mn.nomada.stream.dlq.Dlq;
import org.junit.jupiter.api.Test;

class RawPacketRowsTest {

  private static final ObjectMapper JSON = new ObjectMapper();
  static final String TENANT = "019b76e9-ea40-7ea1-8569-05cf5691a602";
  static final String UNIT = "019b76e9-ea40-7ea1-8569-05cf5691a603";
  static final String PACKET = "019b76e9-ea40-7ea1-8569-05cf5691a604";

  static RawPacket.Builder raw() {
    return RawPacket.newBuilder()
        .setPacketId(PACKET)
        .setDeviceIdentifier("352098110100011")
        .setTenantId(TENANT)
        .setUnitId(UNIT)
        .setProtocol("teltonika")
        .setTransport(Transport.TRANSPORT_TCP)
        .setPayload(ByteString.copyFrom(new byte[] {0x00, 0x0f, (byte) 0xab, 0x7f}))
        .setReceivedAt(Timestamp.newBuilder().setSeconds(1_765_843_200L).setNanos(123_000_000))
        .setGatewayInstance("gw-1")
        .setSite("dc1")
        .setRemoteAddress("10.0.0.5:51234")
        .setTraceId("0af7651916cd43dd8448eb211c80319c");
  }

  private static <T> JsonNode row(RowFormat<T> format, T value) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    format.write(value, out);
    String text = out.toString(java.nio.charset.StandardCharsets.UTF_8);
    assertEquals('\n', text.charAt(text.length() - 1), "мөр шилжүүлэгээр төгсөнө");
    return JSON.readTree(text);
  }

  @Test
  void rawPacketRow() throws IOException {
    JsonNode r = row(RawPacketRows.RAW, raw().build());
    assertEquals(TENANT, r.get("tenant_id").asText());
    assertEquals(UNIT, r.get("unit_id").asText());
    assertEquals("2025-12-16 00:00:00.123", r.get("received_at").asText());
    assertEquals("000FAB7F", r.get("payload_hex").asText());
    assertEquals("tcp", r.get("transport").asText());
    assertEquals("352098110100011", r.get("device_identifier").asText());
    assertEquals("10.0.0.5:51234", r.get("remote_address").asText());
    assertEquals("raw_packets", RawPacketRows.RAW.table());
  }

  @Test
  void rawPacketNeedsTenantAndUnit() {
    RowFormat.Rejection r = RawPacketRows.RAW.invalid(raw().setTenantId("").build());
    assertNotNull(r);
    assertEquals(Dlq.Reason.INVALID_ID, r.reason());
    assertNull(RawPacketRows.RAW.invalid(raw().build()));
  }

  @Test
  void unknownDeviceGetsZeroIds() throws IOException {
    UndecodedPacket u =
        UndecodedPacket.newBuilder()
            .setRaw(raw().clearTenantId().clearUnitId())
            .setReason(UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE)
            .setDetail("x".repeat(3000))
            .setDecoderVersion("abc123")
            .build();
    assertNull(RawPacketRows.UNDECODED.invalid(u), "танигдаагүй төхөөрөмж — tenant/unit хоосон OK");
    JsonNode r = row(RawPacketRows.UNDECODED, u);
    assertEquals(RawPacketRows.ZERO_UUID, r.get("tenant_id").asText());
    assertEquals(RawPacketRows.ZERO_UUID, r.get("unit_id").asText());
    assertEquals("unknown_device", r.get("reason").asText());
    assertEquals(RawPacketRows.MAX_DETAIL, r.get("detail").asText().length());
    // failed_at байхгүй бол хүлээн авсан цаг.
    assertEquals("2025-12-16 00:00:00.123", r.get("failed_at").asText());
    assertEquals("undecoded_packets", RawPacketRows.UNDECODED.table());
    assertNull(r.get("resolved_at"), "задраагүй хэвээр");
    JsonNode mended =
        row(
            RawPacketRows.UNDECODED,
            u.toBuilder().setResolvedAt(u.getRaw().getReceivedAt()).build());
    assertEquals("2025-12-16 00:00:00.123", mended.get("resolved_at").asText());
  }

  @Test
  void undecodedRejectsBadIdsMissingTimeAndHugePayload() {
    RowFormat.Rejection badId =
        RawPacketRows.UNDECODED.invalid(
            UndecodedPacket.newBuilder().setRaw(raw().setUnitId("not-a-uuid")).build());
    assertNotNull(badId);
    assertEquals(Dlq.Reason.INVALID_ID, badId.reason());

    RowFormat.Rejection noTime =
        RawPacketRows.UNDECODED.invalid(
            UndecodedPacket.newBuilder().setRaw(raw().clearReceivedAt()).build());
    assertNotNull(noTime);
    assertEquals(Dlq.Reason.INVALID, noTime.reason());

    RowFormat.Rejection huge =
        RawPacketRows.RAW.invalid(
            raw()
                .setPayload(ByteString.copyFrom(new byte[RawPacketRows.MAX_PAYLOAD_BYTES + 1]))
                .build());
    assertNotNull(huge);
    assertEquals(Dlq.Reason.INVALID, huge.reason());
  }
}
