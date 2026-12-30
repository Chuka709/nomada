package mn.nomada.gateway.pipeline;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.google.protobuf.ByteString;
import io.netty.buffer.Unpooled;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;
import mn.nomada.gateway.Main;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.protocol.ProtocolSpec;
import mn.nomada.gateway.protocol.Protocols;
import mn.nomada.schemas.telemetry.v1.DeviceTimeStatus;
import mn.nomada.schemas.telemetry.v1.RawPacket;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** ADR-0044: хадгалсан пакетыг дахин задлахад шууд ирсэнтэй нь яг ижил бичлэг гарна. */
class RedecoderTest {

  private static final Set<String> TEXT = Set.of("h02", "gps103", "fifotrack", "wialon");
  private final Redecoder redecoder = new Redecoder(Main.DECODER_VERSION);

  private static ProtocolSpec spec(String protocol) {
    ProtocolSpec spec = Protocols.byName().get(protocol);
    if (spec == null) {
      throw new IllegalArgumentException(protocol);
    }
    return spec;
  }

  private static List<byte[]> frames(String protocol) throws IOException {
    if (protocol.equals("teltonika")) {
      return Teltonika.vectors();
    }
    return GateHarness.vectorLines(protocol).stream()
        .map(l ->
            TEXT.contains(protocol)
                ? l.getBytes(StandardCharsets.UTF_8)
                : HexFormat.of().parseHex(l))
        .toList();
  }

  private static void login(GateHarness gate, String protocol) {
    switch (protocol) {
      case "teltonika" -> gate.send(Teltonika.login(Teltonika.IMEI));
      case "gt06" -> gate.send(Gt06GateTest.login(Teltonika.IMEI));
      case "wialon" -> gate.send("#L#" + Teltonika.IMEI + ";NA\r\n");
      default -> {}
    }
  }

  /** Нэг фрейм, бодит холболтоор. Мессеж бүр id-тай протоколд тэр id-г нь бүртгээд дахин. */
  private static GateHarness live(String protocol, byte[] frame) throws IOException {
    GateHarness gate = new GateHarness(spec(protocol));
    gate.sink.autoComplete = true;
    for (int attempt = 0; attempt < 2; attempt++) {
      gate.newChannel();
      login(gate, protocol);
      gate.sink.sent.clear();
      gate.channel.pipeline().remove("frame"); // вектор бүр нь бүтэн фрейм
      gate.channel.writeInbound(Unpooled.copiedBuffer(frame));
      gate.channel.runPendingTasks();
      if (gate.topic(Topics.RAW_UNDECODED).isEmpty()
          || gate.undecoded(0).getReason() != UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE) {
        break;
      }
      String identifier = gate.undecoded(0).getRaw().getDeviceIdentifier();
      if (identifier.isEmpty()) {
        break;
      }
      Teltonika.register(gate.registry, identifier, true, 1);
    }
    return gate;
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "teltonika",
        "gt06",
        "wialon",
        "h02",
        "gps103",
        "ruptela",
        "meitrack",
        "fifotrack"
      })
  void sameRecordsAsLive(String protocol) throws Exception {
    int compared = 0;
    for (byte[] frame : frames(protocol)) {
      GateHarness gate = live(protocol, frame);
      List<FakeSink.Sent> records = gate.topic(Topics.TELEMETRY_DECODED);
      if (records.isEmpty() || !gate.topic(Topics.RAW_UNDECODED).isEmpty()) {
        continue;
      }
      RawPacket raw = RawPacket.parseFrom(gate.topic(Topics.RAW_PACKETS).get(0).value());
      Redecoder.Result again = redecoder.decode(spec(protocol), raw);
      assertTrue(again.complete(), protocol);
      assertEquals(records.size(), again.records().size(), protocol);
      for (int i = 0; i < records.size(); i++) {
        assertEquals(
            timed(records.get(i).value()), timed(again.records().get(i)), protocol + " #" + i);
      }
      compared++;
    }
    assertTrue(compared > 0, protocol + ": харьцуулах вектор алга");
  }

  /**
   * Цаггүй мессежийн «одоо» нь шууд ирэхэд хүлээн авснаас хэдэн мс хойш — нэг болгож харьцуулна.
   */
  private static TelemetryRecord timed(byte[] value) throws IOException {
    TelemetryRecord record = TelemetryRecord.parseFrom(value);
    Duration late =
        Duration.between(
            Messages.toInstant(record.getServerTime()), Messages.toInstant(record.getDeviceTime()));
    return late.abs().compareTo(Duration.ofSeconds(5)) < 0
        ? record.toBuilder().setDeviceTime(record.getServerTime()).build()
        : record;
  }

  /** Цаггүй мессежийг өнөөдрийн цэг болгохгүй: хүлээн авсан цаг нь. */
  @Test
  void messageWithoutTimeKeepsTheReceivedTime() throws Exception {
    RawPacket raw = wialon("#D#NA;NA;5355.09260;N;02732.40990;E;0;0;300;7;1;0;0;;NA;NA");
    Redecoder.Result result = redecoder.decode(spec("wialon"), raw);
    TelemetryRecord record = TelemetryRecord.parseFrom(result.records().get(0));
    assertEquals(raw.getReceivedAt(), record.getDeviceTime());
    assertEquals(DeviceTimeStatus.DEVICE_TIME_STATUS_OK, record.getDeviceTimeStatus());
  }

  @Test
  void belongsToTheOwnerAndTimeStoredWithThePacket() throws Exception {
    RawPacket raw = teltonika(Teltonika.vectors().get(0));
    Redecoder.Result result = redecoder.decode(spec("teltonika"), raw);
    TelemetryRecord record = TelemetryRecord.parseFrom(result.records().get(0));
    assertEquals(raw.getTenantId(), record.getTenantId());
    assertEquals(raw.getUnitId(), record.getUnitId());
    assertEquals(raw.getPacketId(), record.getPacketId());
    assertEquals(raw.getTraceId(), record.getTraceId());
    assertEquals(raw.getReceivedAt(), record.getServerTime());
  }

  @Test
  void stillBrokenPacketGivesNothing() throws Exception {
    byte[] frame = Teltonika.vectors().get(0).clone();
    frame[frame.length - 1] ^= 0x55; // CRC буруу
    Redecoder.Result result = redecoder.decode(spec("teltonika"), teltonika(frame));
    assertFalse(result.complete());
    assertTrue(result.records().isEmpty());
  }

  /** Бичлэггүй болсон пакетыг «зассан» гэж тэмдэглэж нуухгүй. */
  @Test
  void packetWithoutRecordsIsNotComplete() {
    RawPacket heartbeat =
        teltonika(new byte[0]).toBuilder()
            .setProtocol("gt06")
            .setPayload(ByteString.copyFrom(Gt06GateTest.login(Teltonika.IMEI)))
            .build();
    assertFalse(redecoder.decode(spec("gt06"), heartbeat).complete());
  }

  /** Нэвтрэлт нь хадгалагдаагүй ч 2.0-ийн CRC-г бичлэг гэж тоолохгүй; хэсэгчилсэн нь дутуу. */
  @Test
  void wialonVersionComesFromTheFrame() {
    String ok = "090914;073235;5355.09260;N;02732.40990;E;0;0;300;7;1;0;0;;NA;NA";
    RawPacket two = wialon(WialonGateTest.blackBox(ok, ok));
    Redecoder.Result both = redecoder.decode(spec("wialon"), two);
    assertEquals(2, both.records().size());
    assertTrue(both.complete());

    Redecoder.Result half =
        redecoder.decode(spec("wialon"), wialon(WialonGateTest.blackBox(ok, "эвдэрсэн")));
    assertEquals(1, half.records().size());
    assertFalse(half.complete());

    // 1.1: CRC-гүй.
    assertTrue(redecoder.decode(spec("wialon"), wialon("#D#" + ok)).complete());
  }

  private static RawPacket wialon(String line) {
    return teltonika(line.strip().getBytes(StandardCharsets.UTF_8)).toBuilder()
        .setProtocol("wialon")
        .build();
  }

  private static RawPacket teltonika(byte[] payload) {
    return RawPacket.newBuilder()
        .setPacketId("0193b0c1-7e8f-7a90-b1c2-d3e4f5a6b7d9")
        .setDeviceIdentifier(Teltonika.IMEI)
        .setTenantId("00000000-0000-7000-8000-000000000009")
        .setUnitId("00000000-0000-7000-8000-000000000099")
        .setProtocol("teltonika")
        .setPayload(ByteString.copyFrom(payload))
        .setReceivedAt(com.google.protobuf.Timestamp.newBuilder().setSeconds(1_797_000_000))
        .setGatewayInstance("gw-old")
        .setSite("dc2")
        .setRemoteAddress("10.0.0.1:1")
        .setTraceId("4bf92f3577b34da6a3ce929d0e0e4737")
        .build();
  }
}
