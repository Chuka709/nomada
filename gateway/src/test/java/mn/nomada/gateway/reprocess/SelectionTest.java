package mn.nomada.gateway.reprocess;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.google.protobuf.ByteString;
import com.google.protobuf.Timestamp;
import java.time.Instant;
import java.util.Set;
import mn.nomada.gateway.reprocess.Selection.Filter;
import mn.nomada.gateway.reprocess.Selection.Verdict;
import mn.nomada.schemas.telemetry.v1.RawPacket;
import mn.nomada.schemas.telemetry.v1.UndecodedPacket;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.junit.jupiter.api.Test;

class SelectionTest {

  private static final Set<String> TENANTS = Set.of("t1");
  private static final Filter ALL = new Filter(null, null, null, null);
  private static final RawPacket RAW =
      RawPacket.newBuilder()
          .setTenantId("t1")
          .setUnitId("u1")
          .setDeviceIdentifier("356307042441013")
          .setProtocol("teltonika")
          .setPayload(ByteString.copyFromUtf8("x"))
          .setReceivedAt(Timestamp.newBuilder().setSeconds(1000))
          .build();

  private static Verdict of(RawPacket raw, UndecodedReason reason, Filter filter) {
    return Selection.of(
        UndecodedPacket.newBuilder().setRaw(raw).setReason(reason).build(), filter, TENANTS);
  }

  private static Verdict parse(RawPacket raw) {
    return of(raw, UndecodedReason.UNDECODED_REASON_PARSE_ERROR, ALL);
  }

  @Test
  void onlyDecoderFailuresAreTaken() {
    for (UndecodedReason reason : UndecodedReason.values()) {
      if (reason == UndecodedReason.UNRECOGNIZED) {
        continue;
      }
      boolean take =
          switch (reason) {
            case UNDECODED_REASON_PARSE_ERROR,
                UNDECODED_REASON_INVALID_VALUE,
                UNDECODED_REASON_UNSUPPORTED_FORMAT ->
                true;
            default -> false;
          };
      assertEquals(take ? Verdict.TAKE : Verdict.OTHER, of(RAW, reason, ALL), reason.name());
    }
  }

  @Test
  void dataWithoutAKnownOwnerIsNeverAttributed() {
    assertEquals(Verdict.NO_OWNER, parse(RAW.toBuilder().clearTenantId().build()));
    assertEquals(Verdict.NO_OWNER, parse(RAW.toBuilder().clearUnitId().build()));
    assertEquals(Verdict.TENANT_GONE, parse(RAW.toBuilder().setTenantId("deleted").build()));
  }

  @Test
  void emptyAndUnsupportedAreExplained() {
    assertEquals(Verdict.NO_BYTES, parse(RAW.toBuilder().clearPayload().build()));
    assertEquals(Verdict.NO_DECODER, parse(RAW.toBuilder().setProtocol("other").build()));
  }

  @Test
  void filters() {
    Instant at = Instant.ofEpochSecond(1000);
    assertEquals(Verdict.TAKE, with(new Filter("teltonika", "356307042441013", at, null)));
    assertEquals(Verdict.OTHER, with(new Filter("gt06", null, null, null)));
    assertEquals(Verdict.OTHER, with(new Filter(null, "1", null, null)));
    assertEquals(Verdict.OTHER, with(new Filter(null, null, at.plusSeconds(1), null)));
    assertEquals(Verdict.OTHER, with(new Filter(null, null, null, at)), "until орохгүй");
    assertEquals(Verdict.TAKE, with(new Filter(null, null, null, at.plusSeconds(1))));
  }

  private static Verdict with(Filter filter) {
    return of(RAW, UndecodedReason.UNDECODED_REASON_PARSE_ERROR, filter);
  }
}
