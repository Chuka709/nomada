package mn.nomada.stream.sink;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.google.protobuf.Timestamp;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import mn.nomada.schemas.device.v1.ConnectionCloseReason;
import mn.nomada.schemas.device.v1.DeviceConnection;
import mn.nomada.stream.dlq.Dlq;
import org.junit.jupiter.api.Test;

class ConnectionRowsTest {

  static final String CONNECTION = "019b76e9-ea40-7ea1-8569-05cf5691a605";
  private final ConnectionRows rows = new ConnectionRows();

  static DeviceConnection.Builder open(long second) {
    Timestamp at = Timestamp.newBuilder().setSeconds(second).build();
    return DeviceConnection.newBuilder()
        .setConnectionId(CONNECTION)
        .setTenantId(RawPacketRowsTest.TENANT)
        .setUnitId(RawPacketRowsTest.UNIT)
        .setDeviceIdentifier("352098110100011")
        .setProtocol("teltonika")
        .setConnectedAt(at)
        .setLastSeenAt(at)
        .setMessages(1)
        .setSequence(1);
  }

  private JsonNode row(DeviceConnection c) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    rows.write(c, out);
    return new ObjectMapper().readTree(out.toByteArray());
  }

  @Test
  void openConnectionHasNoEnd() throws IOException {
    JsonNode r = row(open(1_765_843_200L).build());
    assertEquals("2025-12-16 00:00:00.000", r.get("connected_at").asText());
    assertFalse(r.has("disconnected_at"));
    assertFalse(r.has("close_reason"));
  }

  @Test
  void closedConnectionCarriesTheReason() throws IOException {
    JsonNode r =
        row(
            open(1_765_843_200L)
                .setDisconnectedAt(Timestamp.newBuilder().setSeconds(1_765_843_260L))
                .setCloseReason(ConnectionCloseReason.CONNECTION_CLOSE_REASON_IDLE_TIMEOUT)
                .build());
    assertEquals("2025-12-16 00:01:00.000", r.get("disconnected_at").asText());
    assertEquals("idle_timeout", r.get("close_reason").asText());
  }

  @Test
  void rowsClickHouseWouldRejectGoToTheDlq() {
    assertNull(rows.invalid(open(1).build()));
    RowFormat.Rejection id = rows.invalid(open(1).setConnectionId("x").build());
    assertNotNull(id);
    assertEquals(Dlq.Reason.INVALID_ID, id.reason());
    RowFormat.Rejection time = rows.invalid(open(1).clearLastSeenAt().build());
    assertNotNull(time);
    assertEquals(Dlq.Reason.INVALID, time.reason());
  }
}
