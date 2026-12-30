package mn.nomada.gateway.pipeline;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.ByteBufUtil;
import io.netty.buffer.Unpooled;
import io.netty.channel.Channel;
import io.netty.channel.ChannelDuplexHandler;
import io.netty.channel.ChannelFutureListener;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelInboundHandler;
import io.netty.channel.ChannelInboundHandlerAdapter;
import io.netty.channel.ChannelPromise;
import io.netty.handler.codec.DecoderException;
import io.netty.util.AttributeKey;
import io.netty.util.ReferenceCountUtil;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.nio.channels.ClosedChannelException;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BiConsumer;
import mn.nomada.gateway.Ids;
import mn.nomada.gateway.Stats;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.kafka.LogSink;
import mn.nomada.gateway.kafka.RecordSink;
import mn.nomada.gateway.protocol.ProtocolSpec;
import mn.nomada.gateway.registry.DeviceRegistry;
import mn.nomada.gateway.registry.RegisteredDevice;
import mn.nomada.schemas.device.v1.ConnectionCloseReason;
import mn.nomada.schemas.telemetry.v1.RawPacket;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.traccar.NetworkMessage;
import org.traccar.handler.network.AcknowledgementHandler;
import org.traccar.model.Position;
import org.traccar.session.ConnectionManager;
import org.traccar.session.DeviceSession;

/**
 * Дүрэм №2-ийн хэрэгжилт: «ACK-ийг зөвхөн Kafka-д {@code acks=all} бичигдсэний дараа».
 *
 * <p>Pipeline: frame decoder → <b>FrameGate</b> → Traccar decoder → {@link #collector()}. Traccar
 * decoder ACK-ийг {@code decode()} дотроос шууд бичдэг; энэ handler фрейм бүрийн бичилтийг барьж,
 * тухайн фреймийн бүх Kafka бичлэг (raw.packets + telemetry.decoded, эсвэл raw.undecoded)
 * баталгаажсаны дараа фреймийн дарааллаар төхөөрөмж рүү явуулна. Kafka алдаа өгвөл ACK-гүйгээр
 * холболтыг хаана — төхөөрөмж өгөгдлөө хадгалж дахин илгээнэ (давхардлыг stream dedupe хийнэ).
 *
 * <p>Хүлээгдэж буй фрейм байхад уншихыг зогсооно ({@code autoRead=false}, docs/15 backpressure).
 * Бүх төлөв нь холболтын event loop дээр.
 */
public final class FrameGate extends ChannelDuplexHandler {

  private static final Logger LOG = LoggerFactory.getLogger(FrameGate.class);

  /**
   * Graceful shutdown: {@code true} бол хүлээгдэж буй ACK-ийг дуусгасны дараа уншихыг дахин
   * асаахгүй (шинэ фрейм авахгүй).
   */
  public static final AttributeKey<Boolean> DRAINING = AttributeKey.valueOf("nomada.draining");

  /**
   * Холболтыг чөлөөлөх (rolling deploy, ADR-0039): шинэ команд авахгүй, илгээсэн командын хариуг
   * {@link #COMMAND_REPLY_WAIT} хүртэл хүлээж, хүлээгдэж буй ACK-ийг явуулаад хаана. Төхөөрөмж шинэ
   * instance-д дахин холбогдоно.
   */
  public static final Object RETIRE = new Object();

  /** Чөлөөлөх үед командын хариуг хүлээх дээд хугацаа. */
  public static final Duration COMMAND_REPLY_WAIT = Duration.ofSeconds(10);

  private static final Duration COMMAND_REPLY_POLL = Duration.ofMillis(250);

  private final ProtocolSpec spec;
  private final DeviceRegistry registry;
  private final RecordSink sink;
  private final Messages messages;
  private final Stats stats;
  private final CommandDelivery commands;
  private final LogSink connectionLog;

  private final ArrayDeque<Pending> queue = new ArrayDeque<>();
  private @Nullable Pending decoding;
  private boolean closed;
  private boolean retiring;
  private @Nullable ConnectionTrack track;

  public FrameGate(
      ProtocolSpec spec,
      DeviceRegistry registry,
      RecordSink sink,
      Messages messages,
      Stats stats,
      CommandDelivery commands,
      LogSink connectionLog) {
    this.spec = spec;
    this.registry = registry;
    this.sink = sink;
    this.messages = messages;
    this.stats = stats;
    this.commands = commands;
    this.connectionLog = connectionLog;
  }

  private static final class Pending {
    final Frame frame;
    final List<Position> positions = new ArrayList<>();
    final List<Held> writes = new ArrayList<>();
    @Nullable Throwable error;
    boolean published;
    boolean abandoned;
    boolean keepWrites = true;
    boolean closeAfter;
    ConnectionCloseReason closeReason = ConnectionCloseReason.CONNECTION_CLOSE_REASON_DATA_ERROR;

    Pending(Frame frame) {
      this.frame = frame;
    }
  }

  private record Held(Object msg, ChannelPromise promise) {}

  @SuppressWarnings("ArrayRecordComponent") // value-г харьцуулахгүй
  private record Out(String topic, String key, byte[] value) {}

  @Override
  public void handlerAdded(ChannelHandlerContext ctx) {
    track =
        new ConnectionTrack(
            spec.getName(),
            messages,
            connectionLog,
            Instant.now(),
            address(ctx.channel().remoteAddress()));
  }

  /** Traccar decoder-ийн дараа байрлана: гарсан Position-уудыг одоогийн фреймд цуглуулна. */
  public ChannelInboundHandler collector() {
    return new Collector();
  }

  private final class Collector extends ChannelInboundHandlerAdapter {
    @Override
    public void channelRead(ChannelHandlerContext ctx, Object msg) {
      Pending current = decoding;
      if (current != null && msg instanceof Position position) {
        current.positions.add(position);
      } else {
        ReferenceCountUtil.release(msg);
      }
    }

    @Override
    public void exceptionCaught(ChannelHandlerContext ctx, Throwable cause) {
      Pending current = decoding;
      if (current != null) {
        current.error = cause;
      } else {
        LOG.debug("{}: decoder-ийн гадуурх алдаа", ctx.channel().remoteAddress(), cause);
        ConnectionTrack.closing(
            ctx.channel(), ConnectionCloseReason.CONNECTION_CLOSE_REASON_SERVER_ERROR);
        ctx.close();
      }
    }
  }

  // --- Inbound: фрейм ---

  @Override
  public void channelRead(ChannelHandlerContext ctx, Object msg) {
    if (msg instanceof Frame stored) {
      // Хадгалсан пакетыг дахин задлах (Redecoder): id, цаг нь анхныхаараа.
      receive(ctx, Unpooled.wrappedBuffer(stored.payload()), stored);
      return;
    }
    if (!(msg instanceof ByteBuf buf)) {
      ctx.fireChannelRead(msg);
      return;
    }
    if (closed) {
      buf.release();
      return;
    }
    Instant now = Instant.now();
    receive(
        ctx,
        buf,
        new Frame(
            ByteBufUtil.getBytes(buf),
            now,
            System.nanoTime(),
            Ids.uuidV7(now.toEpochMilli()).toString(),
            Ids.traceId(),
            address(ctx.channel().remoteAddress())));
  }

  /** {@code buf} нь фреймийн байт; decoder (эсвэл энэ арга) чөлөөлнө. */
  private void receive(ChannelHandlerContext ctx, ByteBuf buf, Frame frame) {
    stats.frames.increment();
    Channel channel = ctx.channel();
    Pending pending = new Pending(frame);
    queue.add(pending);
    stats.inFlight.incrementAndGet();

    DeviceSession before = channel.attr(ConnectionManager.SESSION).get();
    String integrity = spec.checkIntegrity(channel, pending.frame.payload());
    if (integrity != null) {
      buf.release();
      publish(
          ctx,
          pending,
          reject(pending, before, UndecodedReason.UNDECODED_REASON_CRC_MISMATCH, integrity));
      return;
    }
    channel.attr(DeviceResolver.REJECTION).set(null);
    decoding = pending;
    try {
      // Traccar-ийн decoder NetworkMessage хүлээнэ; буферыг decoder (эсвэл decoderInput) чөлөөлнө.
      ctx.fireChannelRead(
          new NetworkMessage(spec.decoderInput(channel, buf), channel.remoteAddress()));
    } finally {
      decoding = null;
    }
    publish(ctx, pending, plan(channel, pending, before));
    online(channel, pending);
  }

  /**
   * Бүртгэлтэй идэвхтэй төхөөрөмжийн холболт: түүхэнд тэмдэглэж (ADR-0046), хүлээгдэж буй командыг
   * илгээнэ (ADR-0015).
   */
  private void online(Channel channel, Pending pending) {
    DeviceSession session = channel.attr(ConnectionManager.SESSION).get();
    if (session == null || closed || pending.closeAfter) {
      return;
    }
    RegisteredDevice device = registry.find(session.getUniqueId());
    if (device == null || !device.active()) {
      return;
    }
    if (track != null) {
      track.frame(device, pending.positions.size(), pending.frame.receivedAt());
    }
    if (!retiring) {
      commands.online(channel, spec, session.getUniqueId());
    }
  }

  /** Фреймийн үр дүнгээс Kafka-д бичих зүйл ба ACK-ийн шийдвэр. */
  private List<Out> plan(Channel channel, Pending pending, @Nullable DeviceSession before) {
    DeviceSession session = channel.attr(ConnectionManager.SESSION).get();
    DeviceResolver.Rejection rejection = channel.attr(DeviceResolver.REJECTION).getAndSet(null);
    byte[] payload = pending.frame.payload();
    Throwable error = pending.error;
    if (error != null) {
      return parseError(channel, pending, session, error);
    }
    if (session == null) {
      if (spec.isKeepalive(payload)) {
        return List.of();
      }
      if (rejection != null) {
        // Traccar татгалзсан хариугаа (Teltonika: 0) бичсэн — түүнийг илгээгээд хаана. Өмнө нь өөр
        // IMEI-ээр нэвтэрсэн холболт бол shim сессийг цэвэрлэсэн (тэр төхөөрөмжид хамааруулахгүй).
        pending.closeAfter = true;
        pending.closeReason = ConnectionCloseReason.CONNECTION_CLOSE_REASON_DEVICE_REJECTED;
        RawPacket raw = messages.raw(pending.frame, spec.getName(), rejection.identifier(), null);
        return List.of(undecoded(raw, rejection.reason(), "device.registry"));
      }
      String identifier = spec.identifier(payload);
      RegisteredDevice known = identifier != null ? registry.find(identifier) : null;
      if (identifier != null && known != null && known.active()) {
        // Traccar төхөөрөмжийг хайхаас өмнө задалж чадсангүй (fix-гүй г.м.) — raw-ийг хадгалж
        // үлдээнэ.
        RawPacket raw = messages.raw(pending.frame, spec.getName(), identifier, known);
        List<Out> outs = new ArrayList<>(2);
        outs.add(new Out(Topics.RAW_PACKETS, known.unitId(), raw.toByteArray()));
        unparsed(channel, pending, raw, outs);
        return outs;
      }
      return reject(
          pending, null, UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE, "нэвтрэлтгүй өгөгдөл");
    }
    RegisteredDevice device = registry.find(session.getUniqueId());
    if (device == null || !device.active()) {
      // Холбогдсоны дараа registry-ээс хасагдсан/идэвхгүй болсон.
      pending.closeReason = ConnectionCloseReason.CONNECTION_CLOSE_REASON_DEVICE_REJECTED;
      return reject(
          pending,
          session,
          device == null
              ? UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE
              : UndecodedReason.UNDECODED_REASON_INACTIVE_DEVICE,
          "device.registry (холболтын дунд)");
    }
    boolean login = before == null || !before.getUniqueId().equals(session.getUniqueId());
    if (spec.isKeepalive(payload)
        || (login && pending.positions.isEmpty() && spec.isLogin(payload))) {
      return List.of(); // амьд байх дохио эсвэл нэвтрэлт — өгөгдөлгүй
    }
    RawPacket raw = messages.raw(pending.frame, spec.getName(), session.getUniqueId(), device);
    List<Out> outs = new ArrayList<>(pending.positions.size() + 2);
    outs.add(new Out(Topics.RAW_PACKETS, device.unitId(), raw.toByteArray()));
    int invalid = 0;
    for (int i = 0; i < pending.positions.size(); i++) {
      Position position = pending.positions.get(i);
      if (!Messages.hasValidCoordinates(position)) {
        invalid++;
        continue;
      }
      outs.add(
          new Out(
              Topics.TELEMETRY_DECODED,
              device.unitId(),
              messages.record(raw, i, position).toByteArray()));
    }
    stats.records.add(pending.positions.size() - invalid);
    commandResponse(session.getUniqueId(), pending, outs);
    if (invalid > 0) {
      outs.add(
          undecoded(
              raw,
              UndecodedReason.UNDECODED_REASON_INVALID_VALUE,
              invalid + " бичлэгийн координат хүрээнээс гадуур"));
    }
    unparsed(channel, pending, raw, outs);
    return outs;
  }

  /**
   * Хүлээж буй командын хариу (Traccar-ийн {@code result}: Teltonika Codec 12, GT06 0x15 г.м.):
   * фреймийн бусад бичлэгтэй хамт Kafka-д бичигдэнэ. Нэг фреймд нэг л хариу.
   */
  private void commandResponse(String identifier, Pending pending, List<Out> outs) {
    for (Position position : pending.positions) {
      if (position.getAttributes().get(Position.KEY_RESULT) instanceof String result) {
        byte[] response = commands.response(identifier, result);
        if (response != null) {
          outs.add(new Out(Topics.DEVICE_COMMAND_RESULTS, identifier, response));
        }
        return;
      }
    }
  }

  /**
   * Traccar зарим/бүх бичлэгийг алгассан (бүтэц буруу, {@link ProtocolSpec#expectedRecords}): raw
   * хадгалагдсан тул PARSE_ERROR тэмдэглээд Traccar-ийн хариу, эсвэл {@link
   * ProtocolSpec#unparsedReply}-г өгнө.
   */
  private void unparsed(Channel channel, Pending pending, RawPacket raw, List<Out> outs) {
    byte[] payload = pending.frame.payload();
    int expected = spec.expectedRecords(channel, payload);
    if (expected <= pending.positions.size()) {
      return;
    }
    outs.add(
        undecoded(
            raw,
            UndecodedReason.UNDECODED_REASON_PARSE_ERROR,
            (expected - pending.positions.size()) + "/" + expected + " бичлэг задарсангүй"));
    if (pending.writes.isEmpty()) {
      Object reply = spec.unparsedReply(channel, payload);
      if (reply != null) {
        pending.writes.add(new Held(reply, channel.newPromise()));
      }
    }
  }

  /**
   * CRC зөв, decoder exception (ADR-0009): бүртгэлтэй идэвхтэй төхөөрөмж ба протокол хариу үүсгэж
   * чадвал raw.undecoded-д бичигдсэний дараа «хүлээн авлаа» гэж хариулж, холболтыг үлдээнэ.
   */
  private List<Out> parseError(
      Channel channel, Pending pending, @Nullable DeviceSession session, Throwable error) {
    RegisteredDevice device = session != null ? registry.find(session.getUniqueId()) : null;
    Object ack =
        device != null && device.active()
            ? spec.parseErrorAck(channel, pending.frame.payload())
            : null;
    if (ack == null) {
      return reject(
          pending, session, UndecodedReason.UNDECODED_REASON_PARSE_ERROR, describe(error));
    }
    for (Held held : pending.writes) { // decoder exception-оос өмнө бичсэн хариу найдваргүй
      ReferenceCountUtil.release(held.msg());
      held.promise().tryFailure(new IllegalStateException("decoder алдаа — хариуг орлуулсан"));
    }
    pending.writes.clear();
    pending.writes.add(new Held(ack, channel.newPromise()));
    String identifier = Objects.requireNonNull(session).getUniqueId();
    RawPacket raw = messages.raw(pending.frame, spec.getName(), identifier, device);
    return List.of(
        undecoded(raw, UndecodedReason.UNDECODED_REASON_PARSE_ERROR, describe(error) + " (ACK)"));
  }

  /** ACK-гүйгээр (decoder-ийн бичсэнийг хаяж) raw.undecoded-д бичээд холболтыг хаана. */
  private List<Out> reject(
      Pending pending, @Nullable DeviceSession session, UndecodedReason reason, String detail) {
    pending.keepWrites = false;
    pending.closeAfter = true;
    String identifier = session != null ? session.getUniqueId() : "";
    RegisteredDevice device = session != null ? registry.find(identifier) : null;
    RawPacket raw = messages.raw(pending.frame, spec.getName(), identifier, device);
    return List.of(undecoded(raw, reason, detail));
  }

  private Out undecoded(RawPacket raw, UndecodedReason reason, String detail) {
    stats.undecoded.increment();
    return new Out(
        Topics.RAW_UNDECODED,
        undecodedKey(raw),
        messages.undecoded(raw, reason, detail).toByteArray());
  }

  /** Төхөөрөмж тодорхойгүй (нэвтрэлтээс өмнөх) пакетыг нэг partition-д овоолохгүй. */
  static String undecodedKey(RawPacket raw) {
    return raw.getDeviceIdentifier().isEmpty() ? raw.getPacketId() : raw.getDeviceIdentifier();
  }

  private void publish(ChannelHandlerContext ctx, Pending pending, List<Out> outs) {
    if (outs.isEmpty()) {
      pending.published = true;
      drain(ctx);
      return;
    }
    ctx.channel().config().setAutoRead(false);
    // Бүгд амжилттай бол нэг удаа; аль нэг нь алдаа өгмөгц (бусдыг хүлээлгүй) нэг удаа.
    AtomicInteger remaining = new AtomicInteger(outs.size());
    AtomicBoolean reported = new AtomicBoolean();
    BiConsumer<Object, @Nullable Throwable> onEach =
        (ignored, error) -> {
          boolean last = error == null && remaining.decrementAndGet() == 0;
          if ((error != null || last) && reported.compareAndSet(false, true)) {
            try {
              ctx.executor().execute(() -> onPublished(ctx, pending, error));
            } catch (RejectedExecutionException e) {
              LOG.debug("event loop унтарсан, фреймийн ACK хаягдлаа");
            }
          }
        };
    try {
      for (Out out : outs) {
        sink.send(out.topic(), out.key(), out.value()).whenComplete(onEach);
      }
    } catch (RuntimeException e) {
      if (reported.compareAndSet(false, true)) {
        onPublished(ctx, pending, e);
      }
    }
  }

  private void onPublished(ChannelHandlerContext ctx, Pending pending, @Nullable Throwable error) {
    if (pending.abandoned) {
      return;
    }
    if (error != null) {
      stats.kafkaFailures.increment();
      LOG.warn(
          "{}: Kafka-д бичиж чадсангүй — ACK-гүй хаана (төхөөрөмж дахин илгээнэ): {}",
          ctx.channel().remoteAddress(),
          error.toString());
      ConnectionTrack.closing(
          ctx.channel(), ConnectionCloseReason.CONNECTION_CLOSE_REASON_SERVER_ERROR);
      abandonAll();
      ctx.close();
      return;
    }
    pending.published = true;
    drain(ctx);
  }

  /** Дарааллын эхнээс баталгаажсан фреймүүдийн ACK-ийг явуулна. */
  private void drain(ChannelHandlerContext ctx) {
    boolean wrote = false;
    while (!queue.isEmpty() && queue.peekFirst().published) {
      Pending pending = queue.pollFirst();
      stats.inFlight.decrementAndGet();
      if (pending.keepWrites) {
        for (Held held : pending.writes) {
          ctx.write(held.msg(), held.promise());
          wrote = true;
        }
        if (!pending.writes.isEmpty()) {
          stats.acked.increment();
          stats.recordAckLatency(System.nanoTime() - pending.frame.receivedNanos());
        }
      } else {
        drop(pending);
      }
      if (pending.closeAfter) {
        ConnectionTrack.closing(ctx.channel(), pending.closeReason);
        abandonAll();
        ctx.writeAndFlush(Unpooled.EMPTY_BUFFER).addListener(ChannelFutureListener.CLOSE);
        return;
      }
    }
    if (wrote) {
      ctx.flush();
    }
    if (!queue.isEmpty() || closed) {
      return;
    }
    if (!Boolean.TRUE.equals(ctx.channel().attr(DRAINING).get())) {
      if (!ctx.channel().config().isAutoRead()) {
        ctx.channel().config().setAutoRead(true);
      }
    } else if (retiring) {
      ConnectionTrack.closing(
          ctx.channel(), ConnectionCloseReason.CONNECTION_CLOSE_REASON_GATEWAY_RESTART);
      ctx.writeAndFlush(Unpooled.EMPTY_BUFFER).addListener(ChannelFutureListener.CLOSE);
    }
  }

  @Override
  public void userEventTriggered(ChannelHandlerContext ctx, Object evt) throws Exception {
    if (!evt.equals(RETIRE)) {
      super.userEventTriggered(ctx, evt);
      return;
    }
    if (!retiring) {
      retiring = true;
      commands.offline(ctx.channel());
      retire(ctx, System.nanoTime() + COMMAND_REPLY_WAIT.toNanos());
    }
  }

  private void retire(ChannelHandlerContext ctx, long deadline) {
    if (closed || !ctx.channel().isActive()) {
      return;
    }
    DeviceSession session = ctx.channel().attr(ConnectionManager.SESSION).get();
    if (session != null
        && commands.inProgress(session.getUniqueId())
        && System.nanoTime() - deadline < 0) {
      // Хариу ирж чадахаар хэвийн уншсаар байна.
      var unused =
          ctx.executor()
              .schedule(
                  () -> retire(ctx, deadline),
                  COMMAND_REPLY_POLL.toMillis(),
                  TimeUnit.MILLISECONDS);
      return;
    }
    ctx.channel().attr(DRAINING).set(true);
    ctx.channel().config().setAutoRead(false);
    drain(ctx);
  }

  private void abandonAll() {
    closed = true;
    Pending pending;
    while ((pending = queue.pollFirst()) != null) {
      pending.abandoned = true;
      stats.inFlight.decrementAndGet();
      drop(pending);
    }
  }

  private void drop(Pending pending) {
    for (Held held : pending.writes) {
      ReferenceCountUtil.release(held.msg());
      held.promise().tryFailure(new ClosedChannelException());
    }
    if (!pending.writes.isEmpty()) {
      stats.droppedAcks.increment();
    }
    pending.writes.clear();
  }

  // --- Outbound: decoder-ийн бичилт ---

  @Override
  public void write(ChannelHandlerContext ctx, Object msg, ChannelPromise promise) {
    if (msg instanceof AcknowledgementHandler.Event) {
      promise.trySuccess(); // Traccar-ийн дотоод event — манай ACK-ийн логик энэ handler
      return;
    }
    Object out = msg instanceof NetworkMessage network ? network.getMessage() : msg;
    Pending target = decoding != null ? decoding : queue.peekLast();
    if (target != null) {
      target.writes.add(new Held(out, promise));
      return;
    }
    if (closed) {
      ReferenceCountUtil.release(out);
      promise.tryFailure(new ClosedChannelException());
      return;
    }
    ctx.write(out, promise);
  }

  @Override
  public void flush(ChannelHandlerContext ctx) {
    if (decoding == null && queue.isEmpty()) {
      ctx.flush();
    }
  }

  /** Traccar decoder эсвэл сервер хаав: шалтгаанаа хэлээгүй бол манай тал. */
  @Override
  public void close(ChannelHandlerContext ctx, ChannelPromise promise) {
    ConnectionTrack.closing(
        ctx.channel(), ConnectionCloseReason.CONNECTION_CLOSE_REASON_SERVER_ERROR);
    ctx.close(promise);
  }

  @Override
  public void channelInactive(ChannelHandlerContext ctx) throws Exception {
    abandonAll();
    commands.offline(ctx.channel());
    if (track != null) {
      track.closed(ctx.channel(), Instant.now());
    }
    super.channelInactive(ctx);
  }

  @Override
  public void exceptionCaught(ChannelHandlerContext ctx, Throwable cause) {
    if (cause instanceof DecoderException && !closed) {
      ConnectionTrack.closing(
          ctx.channel(), ConnectionCloseReason.CONNECTION_CLOSE_REASON_DATA_ERROR);
      recordFramingError(ctx, cause);
    } else {
      ConnectionTrack.closing(
          ctx.channel(),
          cause instanceof IOException
              ? ConnectionCloseReason.CONNECTION_CLOSE_REASON_NETWORK_ERROR
              : ConnectionCloseReason.CONNECTION_CLOSE_REASON_SERVER_ERROR);
      LOG.debug("{}: {}", ctx.channel().remoteAddress(), cause.toString());
    }
    ctx.close();
  }

  /**
   * Frame decoder-ийн алдаа (хэт урт, сөрөг урт г.м.): фреймийн хил тодорхойгүй тул байтыг салгаж
   * авах боломжгүй. ACK өгөхгүй (төхөөрөмж дахин илгээнэ); болсон явдлыг raw.undecoded-д (хоосон
   * payload, PARSE_ERROR) тэмдэглэнэ — Kafka-гийн баталгааг хүлээхгүй, холболтыг шууд хаана.
   */
  private void recordFramingError(ChannelHandlerContext ctx, Throwable cause) {
    Channel channel = ctx.channel();
    DeviceSession session = channel.attr(ConnectionManager.SESSION).get();
    String identifier = session != null ? session.getUniqueId() : "";
    LOG.warn("{} ({}): фреймийн алдаа — {}", channel.remoteAddress(), identifier, cause.toString());
    Instant now = Instant.now();
    Frame frame =
        new Frame(
            new byte[0],
            now,
            System.nanoTime(),
            Ids.uuidV7(now.toEpochMilli()).toString(),
            Ids.traceId(),
            address(channel.remoteAddress()));
    RawPacket raw =
        messages.raw(
            frame,
            spec.getName(),
            identifier,
            identifier.isEmpty() ? null : registry.find(identifier));
    Out out =
        undecoded(raw, UndecodedReason.UNDECODED_REASON_PARSE_ERROR, "фрейм: " + describe(cause));
    try {
      sink.send(out.topic(), out.key(), out.value())
          .whenComplete((ignored, error) -> {
            if (error != null) {
              LOG.warn("raw.undecoded-д фреймийн алдааг бичиж чадсангүй: {}", error.toString());
            }
          });
    } catch (RuntimeException e) {
      LOG.warn("raw.undecoded-д фреймийн алдааг бичиж чадсангүй: {}", e.toString());
    }
  }

  private static String describe(Throwable error) {
    return error.getClass().getSimpleName() + ": " + error.getMessage();
  }

  static String address(@Nullable SocketAddress address) {
    if (address instanceof InetSocketAddress inet && inet.getAddress() != null) {
      return inet.getAddress().getHostAddress() + ":" + inet.getPort();
    }
    return String.valueOf(address);
  }
}
