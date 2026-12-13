package mn.nomada.gateway.pipeline;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.ByteBufUtil;
import io.netty.buffer.Unpooled;
import io.netty.channel.embedded.EmbeddedChannel;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Objects;
import mn.nomada.gateway.Stats;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.protocol.ProtocolSpec;
import mn.nomada.gateway.registry.DeviceRegistry;
import mn.nomada.schemas.telemetry.v1.UndecodedPacket;
import org.jspecify.annotations.Nullable;

/** Протоколын gate тестийн туслах: EmbeddedChannel + FakeSink + registry. */
final class GateHarness {

  final DeviceRegistry registry = new DeviceRegistry();
  final FakeSink sink = new FakeSink();
  final Stats stats = new Stats();
  final ProtocolSpec spec;
  EmbeddedChannel channel;

  GateHarness(ProtocolSpec spec) {
    this.spec = spec;
    Teltonika.register(registry, Teltonika.IMEI, true, 1);
    this.channel = newChannel();
  }

  EmbeddedChannel newChannel() {
    channel = new EmbeddedChannel();
    new ProtocolPipeline(registry, sink, Teltonika.messages(), stats)
        .addTo(channel.pipeline(), spec);
    return channel;
  }

  void send(byte[] bytes) {
    channel.writeInbound(Unpooled.wrappedBuffer(bytes));
    channel.runPendingTasks();
  }

  void send(String text) {
    send(text.getBytes(StandardCharsets.UTF_8));
  }

  void complete() {
    sink.completeAll();
    channel.runPendingTasks();
  }

  /** Төхөөрөмж рүү явсан дараагийн хариу (хоосон flush-ийг алгасна). */
  byte @Nullable [] reply() {
    Object msg;
    while ((msg = channel.readOutbound()) != null) {
      if (msg instanceof ByteBuf buf) {
        try {
          if (buf.isReadable()) {
            return ByteBufUtil.getBytes(buf);
          }
        } finally {
          buf.release();
        }
      }
    }
    return null;
  }

  @Nullable String replyText() {
    byte[] reply = reply();
    return reply == null ? null : new String(reply, StandardCharsets.UTF_8);
  }

  List<FakeSink.Sent> topic(String topic) {
    return sink.topic(topic);
  }

  UndecodedPacket undecoded(int index) throws IOException {
    return UndecodedPacket.parseFrom(sink.topic(Topics.RAW_UNDECODED).get(index).value());
  }

  /** {@code src/test/resources/<протокол>/traccar-vectors.txt}-ийн мөрүүд (тайлбаргүй). */
  static List<String> vectorLines(String protocol) throws IOException {
    try (BufferedReader reader =
        new BufferedReader(
            new InputStreamReader(
                Objects.requireNonNull(
                    GateHarness.class.getResourceAsStream("/" + protocol + "/traccar-vectors.txt")),
                StandardCharsets.UTF_8))) {
      return reader.lines().filter(l -> !l.isEmpty() && !l.startsWith("# ")).toList();
    }
  }
}
