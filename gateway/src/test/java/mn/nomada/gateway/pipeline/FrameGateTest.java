package mn.nomada.gateway.pipeline;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.google.protobuf.InvalidProtocolBufferException;
import io.netty.buffer.ByteBuf;
import io.netty.buffer.ByteBufUtil;
import io.netty.buffer.Unpooled;
import io.netty.channel.embedded.EmbeddedChannel;
import java.io.IOException;
import java.util.List;
import mn.nomada.gateway.Stats;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.protocol.TeltonikaSpec;
import mn.nomada.gateway.registry.DeviceRegistry;
import mn.nomada.schemas.telemetry.v1.RawPacket;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.schemas.telemetry.v1.UndecodedPacket;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class FrameGateTest {

  private final DeviceRegistry registry = new DeviceRegistry();
  private final FakeSink sink = new FakeSink();
  private final Stats stats = new Stats();
  private EmbeddedChannel channel = new EmbeddedChannel();

  @BeforeEach
  void setUp() {
    Teltonika.register(registry, Teltonika.IMEI, true, 1);
    channel = new EmbeddedChannel();
    new ProtocolPipeline(registry, sink, Teltonika.messages(), stats)
        .addTo(channel.pipeline(), new TeltonikaSpec());
  }

  private void send(byte[] bytes) {
    channel.writeInbound(Unpooled.wrappedBuffer(bytes));
    channel.runPendingTasks();
  }

  private void complete() {
    sink.completeAll();
    channel.runPendingTasks();
  }

  /** Төхөөрөмж рүү явсан дараагийн хариу (хаахын өмнөх хоосон flush-ийг алгасна). */
  private byte @Nullable [] reply() {
    ByteBuf buf;
    while ((buf = channel.readOutbound()) != null) {
      try {
        if (buf.isReadable()) {
          return ByteBufUtil.getBytes(buf);
        }
      } finally {
        buf.release();
      }
    }
    return null;
  }

  private static byte[] ack(int count) {
    return new byte[] {0, 0, 0, (byte) count};
  }

  private void login() {
    send(Teltonika.login(Teltonika.IMEI));
    assertArrayEquals(new byte[] {1}, reply(), "нэвтрэлтийг Kafka-гүйгээр шууд зөвшөөрнө");
  }

  @Test
  void ackOnlyAfterKafkaConfirmsEveryRecord() throws Exception {
    login();
    assertTrue(sink.sent.isEmpty(), "нэвтрэлт Kafka-д бичигдэхгүй");
    byte[] frame = Teltonika.vectors().get(1);
    int count = Teltonika.recordCount(frame);

    send(frame);
    assertNull(reply(), "Kafka баталгаажуулаагүй байхад ACK явахгүй");
    assertFalse(channel.config().isAutoRead(), "хүлээх үед уншихыг зогсооно");
    assertEquals(1, sink.topic(Topics.RAW_PACKETS).size());
    assertEquals(count, sink.topic(Topics.TELEMETRY_DECODED).size());

    // Нэгээс бусдыг баталгаажуулсан ч ACK явахгүй.
    for (int i = 0; i < sink.sent.size() - 1; i++) {
      sink.sent.get(i).future().complete(null);
    }
    channel.runPendingTasks();
    assertNull(reply());

    complete();
    assertArrayEquals(ack(count), reply());
    assertTrue(channel.config().isAutoRead());
    assertEquals(0, stats.inFlight.get());
  }

  @Test
  void rawPacketAndRecordsCarryRegistryAndPayload() throws Exception {
    login();
    byte[] frame = Teltonika.vectors().get(1);
    send(frame);
    complete();

    RawPacket raw = RawPacket.parseFrom(sink.topic(Topics.RAW_PACKETS).get(0).value());
    assertEquals(Teltonika.UNIT, sink.topic(Topics.RAW_PACKETS).get(0).key());
    assertEquals(Teltonika.IMEI, raw.getDeviceIdentifier());
    assertEquals(Teltonika.TENANT, raw.getTenantId());
    assertEquals("teltonika", raw.getProtocol());
    assertEquals("dc1", raw.getSite());
    assertArrayEquals(frame, raw.getPayload().toByteArray(), "түүхий байт өөрчлөгдөхгүй");
    assertEquals(7, raw.getPacketId().charAt(14) - '0', "UUIDv7");
    assertEquals(32, raw.getTraceId().length());

    List<FakeSink.Sent> records = sink.topic(Topics.TELEMETRY_DECODED);
    for (int i = 0; i < records.size(); i++) {
      TelemetryRecord record = TelemetryRecord.parseFrom(records.get(i).value());
      assertEquals(Teltonika.UNIT, records.get(i).key());
      assertEquals(raw.getPacketId(), record.getPacketId());
      assertEquals(i, record.getRecordIndex());
      assertEquals(raw.getTraceId(), record.getTraceId());
      assertFalse(record.getParamsMap().isEmpty(), "IO параметрүүд хадгалагдана");
    }
  }

  /**
   * Traccar-ийн бодит пакетууд: CRC зөв бүрийг decode хийж бичлэгийн тоогоор ACK өгнө; Traccar-ийн
   * зориуд эвдэрсэн жишээнүүдээс CRC буруу нь raw.undecoded, урт нь таарахгүй нь ACK-гүй.
   */
  @Test
  void traccarVectorsAreAcknowledgedOrRejectedByCrc() throws Exception {
    sink.autoComplete = true;
    int acked = 0;
    int crcRejected = 0;
    int parseErrors = 0;
    for (byte[] frame : Teltonika.vectors()) {
      setUp();
      login();
      int sentBefore = sink.sent.size();
      send(frame);
      String name = ByteBufUtil.hexDump(frame, 0, 12);
      List<FakeSink.Sent> sent = sink.sent.subList(sentBefore, sink.sent.size());
      int length = java.nio.ByteBuffer.wrap(frame).getInt(4);
      if (length + 12 != frame.length) {
        // Урт нь таарахгүй: ACK хэзээ ч өгөхгүй; бичигдсэн бол зөвхөн raw.undecoded.
        assertNull(reply(), name);
        assertTrue(sent.stream().allMatch(x -> x.topic().equals(Topics.RAW_UNDECODED)), name);
        continue;
      }
      int crc = java.nio.ByteBuffer.wrap(frame).getInt(frame.length - 4);
      if (crc != Teltonika.crc16Arc(frame, 8, length)) {
        assertNull(reply(), name);
        UndecodedPacket packet = UndecodedPacket.parseFrom(sent.get(0).value());
        assertEquals(UndecodedReason.UNDECODED_REASON_CRC_MISMATCH, packet.getReason(), name);
        crcRejected++;
        continue;
      }
      List<FakeSink.Sent> undecoded =
          sent.stream().filter(x -> x.topic().equals(Topics.RAW_UNDECODED)).toList();
      if (!undecoded.isEmpty()) {
        // Traccar зарим жишээг зөвхөн төхөөрөмжийн тохиргоотой (decoder.extended, загвар) задалдаг;
        // анхдагч тохиргоонд задрахгүй. ADR-0009: raw.undecoded-д бичигдсэний дараа бичлэгийн тоог
        // ACK хийнэ (төхөөрөмж гацахгүй), raw хадгалагдсан тул decoder засагдвал дахин
        // боловсруулна.
        UndecodedPacket packet = UndecodedPacket.parseFrom(undecoded.get(0).value());
        assertEquals(UndecodedReason.UNDECODED_REASON_PARSE_ERROR, packet.getReason(), name);
        assertArrayEquals(ack(Teltonika.recordCount(frame)), reply(), name);
        assertTrue(channel.isActive(), name);
        parseErrors++;
        continue;
      }
      assertArrayEquals(ack(Teltonika.recordCount(frame)), reply(), name);
      acked++;
    }
    String summary = "ack=" + acked + " crc=" + crcRejected + " parse=" + parseErrors;
    assertTrue(acked >= 30, summary);
    assertTrue(crcRejected >= 1, summary);
    assertTrue(parseErrors <= 2, summary);
  }

  @Test
  void kafkaFailureClosesWithoutAck() throws Exception {
    login();
    send(Teltonika.vectors().get(0));
    sink.sent.get(0).future().completeExceptionally(new RuntimeException("broker down"));
    channel.runPendingTasks();
    assertNull(reply(), "Kafka алдаа өгвөл ACK өгөхгүй — төхөөрөмж дахин илгээнэ");
    assertFalse(channel.isActive());
    assertEquals(1, stats.kafkaFailures.sum());
    assertEquals(0, stats.inFlight.get());
  }

  @Test
  void synchronousSendFailureClosesWithoutAck() throws Exception {
    login();
    sink.throwOnSend = new IllegalStateException("buffer full");
    send(Teltonika.vectors().get(0));
    assertNull(reply());
    assertFalse(channel.isActive());
  }

  @Test
  void acksAreReleasedInFrameOrder() throws Exception {
    login();
    List<byte[]> vectors = Teltonika.vectors();
    byte[] first = vectors.get(0);
    byte[] second = vectors.get(2);
    channel.writeInbound(Unpooled.wrappedBuffer(first, second));
    channel.runPendingTasks();
    int firstSends = 1 + Teltonika.recordCount(first);

    // Хоёр дахь фреймийг түрүүлж баталгаажуулна.
    for (int i = firstSends; i < sink.sent.size(); i++) {
      sink.sent.get(i).future().complete(null);
    }
    channel.runPendingTasks();
    assertNull(reply(), "өмнөх фрейм баталгаажаагүй байхад дараагийнх нь ACK-гүй");

    complete();
    assertArrayEquals(ack(Teltonika.recordCount(first)), reply());
    assertArrayEquals(ack(Teltonika.recordCount(second)), reply());
  }

  @Test
  void unknownDeviceIsRejectedAndRecorded() throws Exception {
    send(Teltonika.login("356307042441099"));
    assertNull(reply(), "татгалзлыг ч raw.undecoded-д бичигдсэний дараа явуулна");
    complete();
    assertArrayEquals(new byte[] {0}, reply());
    assertFalse(channel.isActive());
    UndecodedPacket undecoded =
        UndecodedPacket.parseFrom(sink.topic(Topics.RAW_UNDECODED).get(0).value());
    assertEquals(UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE, undecoded.getReason());
    assertEquals("356307042441099", undecoded.getRaw().getDeviceIdentifier());
    assertEquals("356307042441099", sink.topic(Topics.RAW_UNDECODED).get(0).key());
    assertTrue(sink.topic(Topics.RAW_PACKETS).isEmpty());
  }

  @Test
  void inactiveDeviceIsRejected() throws Exception {
    Teltonika.register(registry, Teltonika.IMEI, false, 2);
    send(Teltonika.login(Teltonika.IMEI));
    complete();
    assertArrayEquals(new byte[] {0}, reply());
    assertEquals(UndecodedReason.UNDECODED_REASON_INACTIVE_DEVICE, undecoded(0).getReason());
  }

  @Test
  void deactivatedMidConnectionGetsNoAck() throws Exception {
    login();
    Teltonika.register(registry, Teltonika.IMEI, false, 2);
    send(Teltonika.vectors().get(0));
    complete();
    assertNull(reply());
    assertFalse(channel.isActive());
    assertEquals(UndecodedReason.UNDECODED_REASON_INACTIVE_DEVICE, undecoded(0).getReason());
    assertTrue(sink.topic(Topics.TELEMETRY_DECODED).isEmpty());
  }

  @Test
  void crcMismatchIsRecordedAndNotAcknowledged() throws Exception {
    login();
    byte[] frame = Teltonika.vectors().get(0).clone();
    frame[20] ^= 0x01;
    send(frame);
    complete();
    assertNull(reply(), "эвдэрсэн пакетын бичлэгийн тоог ACK хийвэл төхөөрөмж өгөгдлөө устгана");
    assertFalse(channel.isActive());
    UndecodedPacket undecoded = undecoded(0);
    assertEquals(UndecodedReason.UNDECODED_REASON_CRC_MISMATCH, undecoded.getReason());
    assertArrayEquals(frame, undecoded.getRaw().getPayload().toByteArray());
    assertEquals(Teltonika.IMEI, undecoded.getRaw().getDeviceIdentifier());
  }

  @Test
  void dataWithoutLoginIsRejected() throws Exception {
    send(Teltonika.vectors().get(0));
    complete();
    assertNull(reply());
    assertFalse(channel.isActive());
    assertEquals(UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE, undecoded(0).getReason());
  }

  @Test
  void keepaliveIsNotAnErrorAndNotStored() throws Exception {
    login();
    send(new byte[] {(byte) 0xFF});
    assertTrue(sink.sent.isEmpty());
    assertNull(reply());
    assertTrue(channel.isActive());
  }

  @Test
  void closingDropsHeldAcks() throws Exception {
    login();
    send(Teltonika.vectors().get(0));
    channel.close();
    complete();
    assertNull(reply());
    assertEquals(0, stats.inFlight.get());
  }

  @Test
  void secondLoginWithUnknownImeiIsNotAttributedToFirstDevice() throws Exception {
    login();
    send(Teltonika.login("356307042441099"));
    complete();
    assertArrayEquals(new byte[] {0}, reply());
    assertFalse(channel.isActive());
    assertTrue(sink.topic(Topics.RAW_PACKETS).isEmpty(), "өмнөх төхөөрөмжийн нэрээр бичихгүй");
    UndecodedPacket undecoded = undecoded(0);
    assertEquals(UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE, undecoded.getReason());
    assertEquals("356307042441099", undecoded.getRaw().getDeviceIdentifier());
    assertEquals("", undecoded.getRaw().getUnitId());
  }

  @Test
  void undecodedWithoutDeviceIsKeyedByPacketId() throws Exception {
    send(Teltonika.vectors().get(0));
    complete();
    FakeSink.Sent sent = sink.topic(Topics.RAW_UNDECODED).get(0);
    assertEquals(UndecodedPacket.parseFrom(sent.value()).getRaw().getPacketId(), sent.key());
  }

  @Test
  void framingErrorIsRecordedAndCloses() throws Exception {
    login();
    // Өгөгдлийн урт сөрөг (бит 31) — frame decoder алдаа өгнө.
    send(new byte[] {0, 0, 0, 0, (byte) 0x80, 0, 0, 0, 8, 1, 0, 0});
    assertFalse(channel.isActive());
    assertNull(reply());
    UndecodedPacket undecoded = undecoded(0);
    assertEquals(UndecodedReason.UNDECODED_REASON_PARSE_ERROR, undecoded.getReason());
    assertEquals(Teltonika.IMEI, undecoded.getRaw().getDeviceIdentifier());
  }

  @Test
  void drainingKeepsReadingOff() throws Exception {
    login();
    channel.attr(FrameGate.DRAINING).set(true);
    send(Teltonika.vectors().get(1));
    complete();
    assertArrayEquals(ack(Teltonika.recordCount(Teltonika.vectors().get(1))), reply());
    assertFalse(channel.config().isAutoRead(), "унтрах үед шинэ фрейм уншихгүй");
  }

  @Test
  void retiringClosesOnlyAfterTheAckIsSent() throws Exception {
    login();
    byte[] frame = Teltonika.vectors().get(1);
    send(frame);
    channel.pipeline().fireUserEventTriggered(FrameGate.RETIRE);
    channel.runPendingTasks();
    assertTrue(channel.isActive(), "Kafka баталгаажаагүй байхад хаахгүй");
    assertNull(reply());
    complete();
    assertArrayEquals(ack(Teltonika.recordCount(frame)), reply());
    channel.runPendingTasks();
    assertFalse(channel.isActive());
  }

  @Test
  void retiringAnIdleConnectionClosesAtOnce() {
    login();
    channel.pipeline().fireUserEventTriggered(FrameGate.RETIRE);
    channel.runPendingTasks();
    assertFalse(channel.isActive());
  }

  private UndecodedPacket undecoded(int index) throws InvalidProtocolBufferException {
    return UndecodedPacket.parseFrom(sink.topic(Topics.RAW_UNDECODED).get(index).value());
  }

  @Test
  void vectorsAreLoaded() throws IOException {
    assertTrue(Teltonika.vectors().size() >= 30);
  }

  /** Нэг фрейм Kafka-д бичигдээгүй бол түүний араас амжилттай бичигдсэн фрейм ч ACK авахгүй. */
  @Test
  void failureDropsEveryQueuedAck() throws Exception {
    login();
    send(Teltonika.vectors().get(1));
    int first = sink.sent.size();
    send(Teltonika.vectors().get(1));
    for (FakeSink.Sent later : sink.sent.subList(first, sink.sent.size())) {
      later.future().complete(null);
    }
    channel.runPendingTasks();
    assertNull(reply(), "өмнөх фрейм хүлээгдэж байна");
    assertEquals(2, stats.inFlight.get());

    sink.sent.get(0).future().completeExceptionally(new IllegalStateException("kafka"));
    channel.runPendingTasks();
    assertNull(reply());
    assertFalse(channel.isActive());
    assertEquals(0, stats.inFlight.get());
    assertEquals(2, stats.droppedAcks.sum());
    assertEquals(1, stats.kafkaFailures.sum());
  }

  /** Хяналтын тоо: ACK өгсөн фрейм, бичлэг. */
  @Test
  void countsFramesRecordsAndAcks() throws Exception {
    login();
    byte[] frame = Teltonika.vectors().get(1);
    send(frame);
    complete();
    assertArrayEquals(ack(Teltonika.recordCount(frame)), reply());
    assertEquals(2, stats.frames.sum(), "нэвтрэлт ба өгөгдөл");
    assertEquals(Teltonika.recordCount(frame), stats.records.sum());
    assertEquals(2, stats.acked.sum());
    assertEquals(0, stats.droppedAcks.sum());
    assertEquals(0, stats.undecoded.sum());
  }
}
