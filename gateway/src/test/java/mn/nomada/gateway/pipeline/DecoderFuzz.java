package mn.nomada.gateway.pipeline;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.Unpooled;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Random;
import java.util.function.Function;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.protocol.FifotrackSpec;
import mn.nomada.gateway.protocol.Gps103Spec;
import mn.nomada.gateway.protocol.Gt06Spec;
import mn.nomada.gateway.protocol.H02Spec;
import mn.nomada.gateway.protocol.MeitrackSpec;
import mn.nomada.gateway.protocol.ProtocolSpec;
import mn.nomada.gateway.protocol.RuptelaSpec;
import mn.nomada.gateway.protocol.TeltonikaSpec;
import mn.nomada.gateway.protocol.WialonSpec;
import mn.nomada.schemas.telemetry.v1.RawPacket;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;
import mn.nomada.schemas.telemetry.v1.UndecodedPacket;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.jspecify.annotations.Nullable;

/**
 * Decoder-ийн fuzz (docs/14: Jazzer). Fuzz-ийн байтыг протоколын зөв фрейм (урт, CRC/checksum,
 * бүртгэлтэй IMEI) болгож Traccar decoder-ийн гүн рүү хүргэнэ — CRC-гүй санамсаргүй байт эхний
 * шалгалтад л зогсоно. Дунд нь эвдэрсэн байт, Kafka-гийн баталгаа, Kafka-гийн алдааг холино.
 *
 * <p>Шалгах зүйл (аль нь ч зөрчигдвөл алдаа): pipeline-ийн төгсгөлд exception хүрэхгүй; Kafka-д
 * бичсэн бүхэн protobuf-аар задарч, координат хүрээндээ, unit/tenant хоосон биш, undecoded-ийн
 * шалтгаан тодорхой; бүх баталгаа ирсний дараа холболт гацахгүй (хаагдсан эсвэл autoRead); оролтын
 * ByteBuf бүр чөлөөлөгдөнө.
 */
final class DecoderFuzz {

  /** Fuzz-ийн эх сурвалж: Jazzer-ийн {@code FuzzedDataProvider} эсвэл тогтмол seed-тэй Random. */
  interface Input {
    /** {@code [min, max]} хооронд. */
    int nextInt(int min, int max);

    byte[] bytes(int maxLength);

    /** Оролт дууссан (Jazzer); Random-д хэзээ ч үгүй. */
    boolean exhausted();
  }

  static Input of(Random random) {
    return new Input() {
      @Override
      public int nextInt(int min, int max) {
        return min + random.nextInt(max - min + 1);
      }

      @Override
      public byte[] bytes(int maxLength) {
        byte[] bytes = new byte[random.nextInt(maxLength + 1)];
        random.nextBytes(bytes);
        return bytes;
      }

      @Override
      public boolean exhausted() {
        return false;
      }
    };
  }

  /** Нэг протокол: spec, нэвтрэлт (байхгүй бол {@code null}), payload → зөв фрейм. */
  @SuppressWarnings("ArrayRecordComponent") // login нь тестийн тогтмол, өөрчлөгдөхгүй
  record Target(
      String name, ProtocolSpec spec, byte @Nullable [] login, Function<byte[], byte[]> frame) {}

  static final String IMEI = Teltonika.IMEI;

  /** Текст протоколын тэмдэгт: бүтцийн тэмдэгт олонтой — задлагч гүн орно. */
  private static final String TEXT = "0123456789,,,;;.:|*#$-+NSEWAVLBDHQTRXYZabcdef_ /";

  private static final int[] TELTONIKA_CODECS = {0x08, 0x8E, 0x10, 0x0C, 0x0D, 0x0E};
  private static final String[] H02 = {"V1", "V4", "V3", "HTBT", "NBR", "LINK", "VP1", "V19"};
  private static final String[] MEITRACK = {"AAA", "CCC", "CCE", "D00", "D03", "AFF"};
  private static final String[] FIFOTRACK = {"A00", "A01", "A03", "B01", "D05", "D06"};

  static final List<Target> TARGETS =
      List.of(
          new Target(
              "teltonika", new TeltonikaSpec(), Teltonika.login(IMEI), DecoderFuzz::teltonika),
          new Target("gt06", new Gt06Spec(), Gt06GateTest.login(IMEI), DecoderFuzz::gt06),
          new Target(
              "wialon", new WialonSpec(), ascii(WialonGateTest.login(IMEI)), DecoderFuzz::wialon),
          new Target("h02", new H02Spec(), null, DecoderFuzz::h02),
          new Target(
              "gps103", new Gps103Spec(), ascii(Gps103GateTest.login(IMEI)), DecoderFuzz::gps103),
          new Target("ruptela", new RuptelaSpec(), null, DecoderFuzz::ruptela),
          new Target("meitrack", new MeitrackSpec(), null, DecoderFuzz::meitrack),
          new Target("fifotrack", new FifotrackSpec(), null, DecoderFuzz::fifotrack));

  static Target target(String name) {
    return TARGETS.stream().filter(t -> t.name().equals(name)).findFirst().orElseThrow();
  }

  private DecoderFuzz() {}

  private static final int MAX_STEPS = 16;
  private static final int MAX_PAYLOAD = 512;

  /** Нэг оролт: нэвтрэлт → алхмууд → бүх баталгаа → шалгалт. */
  static void run(Target target, Input in) {
    GateHarness gate = new GateHarness(target.spec());
    List<ByteBuf> inputs = new ArrayList<>();
    try {
      if (target.login() != null) {
        write(gate, inputs, target.login());
      }
      int steps = in.nextInt(1, MAX_STEPS);
      for (int i = 0; i < steps && !in.exhausted(); i++) {
        int action = in.nextInt(0, 9);
        if (action <= 5) {
          write(gate, inputs, target.frame().apply(in.bytes(MAX_PAYLOAD)));
        } else if (action <= 7) {
          write(gate, inputs, in.bytes(MAX_PAYLOAD)); // эвдэрсэн/хагас фрейм
        } else if (action == 8) {
          gate.complete();
        } else {
          failOldestPending(gate);
        }
        gate.channel.checkException();
        drainOutbound(gate);
      }
      gate.complete();
      gate.channel.checkException();
      drainOutbound(gate);
      assertTrue(
          !gate.channel.isOpen() || gate.channel.config().isAutoRead(),
          "бүх баталгаа ирсний дараа холболт autoRead=false-оор гацсан");
      checkKafka(gate.sink);
    } finally {
      gate.channel.finishAndReleaseAll();
    }
    for (ByteBuf buf : inputs) {
      assertEquals(0, buf.refCnt(), "оролтын ByteBuf чөлөөлөгдөөгүй (leak)");
    }
  }

  private static void write(GateHarness gate, List<ByteBuf> inputs, byte[] bytes) {
    if (!gate.channel.isOpen() || bytes.length == 0) {
      return;
    }
    ByteBuf buf = Unpooled.wrappedBuffer(bytes);
    inputs.add(buf);
    gate.channel.writeInbound(buf);
    gate.channel.runPendingTasks();
  }

  private static void failOldestPending(GateHarness gate) {
    gate.sink.sent.stream()
        .filter(s -> !s.future().isDone())
        .findFirst()
        .ifPresent(
            s -> s.future().completeExceptionally(new RuntimeException("fuzz: Kafka алдаа")));
    gate.channel.runPendingTasks();
  }

  private static void drainOutbound(GateHarness gate) {
    Object msg;
    while ((msg = gate.channel.readOutbound()) != null) {
      io.netty.util.ReferenceCountUtil.release(msg);
    }
  }

  private static void checkKafka(FakeSink sink) {
    for (FakeSink.Sent sent : sink.sent) {
      try {
        switch (sent.topic()) {
          case Topics.TELEMETRY_DECODED -> {
            TelemetryRecord record = TelemetryRecord.parseFrom(sent.value());
            assertFalse(record.getUnitId().isEmpty(), "telemetry: unit_id хоосон");
            assertFalse(record.getTenantId().isEmpty(), "telemetry: tenant_id хоосон");
            assertEquals(record.getUnitId(), sent.key(), "telemetry: түлхүүр unit_id биш");
            if (record.hasPosition()) {
              double lat = record.getPosition().getLatitude();
              double lon = record.getPosition().getLongitude();
              assertTrue(Double.isFinite(lat) && Math.abs(lat) <= 90, "telemetry: өргөрөг " + lat);
              assertTrue(Double.isFinite(lon) && Math.abs(lon) <= 180, "telemetry: уртраг " + lon);
            }
          }
          case Topics.RAW_PACKETS -> {
            RawPacket raw = RawPacket.parseFrom(sent.value());
            assertFalse(raw.getUnitId().isEmpty(), "raw.packets: бүртгэлгүй төхөөрөмж");
          }
          case Topics.RAW_UNDECODED ->
              assertNotEquals(
                  UndecodedReason.UNDECODED_REASON_UNSPECIFIED,
                  UndecodedPacket.parseFrom(sent.value()).getReason(),
                  "raw.undecoded: шалтгаангүй");
          default -> throw new AssertionError("хүлээгээгүй topic: " + sent.topic());
        }
      } catch (com.google.protobuf.InvalidProtocolBufferException e) {
        throw new AssertionError(sent.topic() + ": protobuf задрахгүй", e);
      }
    }
  }

  // --- Протокол бүрийн зөв фрейм ---

  private static byte[] ascii(String text) {
    return text.getBytes(StandardCharsets.US_ASCII);
  }

  /** Байтыг {@link #TEXT}-ийн тэмдэгт болгоно (текст протоколын checksum ASCII дээр). */
  private static String text(byte[] bytes, int from) {
    StringBuilder out = new StringBuilder(Math.max(0, bytes.length - from));
    for (int i = from; i < bytes.length; i++) {
      out.append(TEXT.charAt((bytes[i] & 0xFF) % TEXT.length()));
    }
    return out.toString();
  }

  private static int first(byte[] p) {
    return p.length == 0 ? 0 : p[0] & 0xFF;
  }

  /**
   * {@code 00000000 | урт | codec | payload | CRC-16/IBM}. Codec-ийг бодит утгаас сонгоно —
   * санамсаргүй codec Traccar-т хүрэхгүй, холболт шууд хаагдана.
   */
  static byte[] teltonika(byte[] payload) {
    byte[] data = payload.length == 0 ? new byte[1] : payload.clone();
    data[0] = (byte) TELTONIKA_CODECS[first(payload) % TELTONIKA_CODECS.length];
    return ByteBuffer.allocate(8 + data.length + 4)
        .putInt(0)
        .putInt(data.length)
        .put(data)
        .putInt(Teltonika.crc16Arc(data, 0, data.length))
        .array();
  }

  /** {@code 7878}: эхний байт протокол, үлдсэн нь агуулга (≤ 240), CRC-ITU. */
  static byte[] gt06(byte[] payload) {
    int length = Math.min(Math.max(payload.length - 1, 0), 240);
    byte[] content = new byte[length];
    System.arraycopy(payload, Math.min(1, payload.length), content, 0, length);
    return Gt06GateTest.frame(first(payload), content, payload.length);
  }

  /** {@code #D#}/{@code #B#}/{@code #SD#} + CRC-16/ARC (Wialon 2.0). */
  static byte[] wialon(byte[] payload) {
    String type = new String[] {"D", "B", "SD", "P", "M"}[first(payload) % 5];
    String body = text(payload, 1).replace('#', ';') + ";"; // '#' нь мөрийн төрлийг эвдэнэ
    String crc = String.format(Locale.ROOT, "%04X", WialonSpec.crc16Arc(body));
    return ascii("#" + type + "#" + body + crc + "\r\n");
  }

  /** {@code *HQ,<id>,<команд>,…#} — id нь бүртгэлтэй IMEI. */
  static byte[] h02(byte[] payload) {
    String command = H02[first(payload) % H02.length];
    // '#' нь H02-ийн фрейм төгсгөгч — дотор нь байвал фрейм хуваагдана (эвдэрсэн байтын алхам
    // үүнийг шалгана).
    return ascii("*HQ," + IMEI + "," + command + "," + text(payload, 1).replace('#', ',') + "#");
  }

  static byte[] gps103(byte[] payload) {
    return ascii("imei:" + IMEI + "," + text(payload, 0) + ";");
  }

  /** 8 байт IMEI + payload, урт ба CRC-16/KERMIT. */
  static byte[] ruptela(byte[] payload) {
    byte[] body =
        ByteBuffer.allocate(8 + payload.length).putLong(Long.parseLong(IMEI)).put(payload).array();
    return RuptelaGateTest.frame(body);
  }

  /** {@code $$<flag><урт>,IMEI,<команд>,<байт>*XX\r\n} — CCC/CCE нь хоёртын. */
  static byte[] meitrack(byte[] payload) {
    char flag = (char) ('A' + first(payload) % 26);
    String command = MEITRACK[first(payload) % MEITRACK.length];
    ByteArrayOutputStream body = new ByteArrayOutputStream();
    body.writeBytes(ascii(IMEI + "," + command + ","));
    if (payload.length > 1) {
      body.write(payload, 1, payload.length - 1);
    }
    return MeitrackGateTest.frame(flag, body.toByteArray());
  }

  /** {@code $$<урт>,IMEI,index,<команд>,…*XOR\r\n}. */
  static byte[] fifotrack(byte[] payload) {
    String command = FIFOTRACK[first(payload) % FIFOTRACK.length];
    return ascii(
        FifotrackGateTest.message(
                IMEI + "," + first(payload) + "," + command + "," + text(payload, 1))
            + "\r\n");
  }
}
