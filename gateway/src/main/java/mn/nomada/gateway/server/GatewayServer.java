package mn.nomada.gateway.server;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import io.netty.bootstrap.ServerBootstrap;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandler;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelInboundHandlerAdapter;
import io.netty.channel.ChannelInitializer;
import io.netty.channel.ChannelOption;
import io.netty.channel.EventLoopGroup;
import io.netty.channel.MultiThreadIoEventLoopGroup;
import io.netty.channel.WriteBufferWaterMark;
import io.netty.channel.group.ChannelGroup;
import io.netty.channel.group.DefaultChannelGroup;
import io.netty.channel.socket.SocketChannel;
import io.netty.handler.timeout.IdleStateEvent;
import io.netty.handler.timeout.IdleStateHandler;
import io.netty.util.concurrent.EventExecutor;
import io.netty.util.concurrent.GlobalEventExecutor;
import java.net.InetSocketAddress;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import mn.nomada.gateway.Stats;
import mn.nomada.gateway.command.CommandQueue;
import mn.nomada.gateway.kafka.LogSink;
import mn.nomada.gateway.kafka.RecordSink;
import mn.nomada.gateway.pipeline.ConnectionTrack;
import mn.nomada.gateway.pipeline.FrameGate;
import mn.nomada.gateway.pipeline.Messages;
import mn.nomada.gateway.pipeline.ProtocolPipeline;
import mn.nomada.gateway.protocol.ProtocolSpec;
import mn.nomada.gateway.registry.DeviceRegistry;
import mn.nomada.schemas.device.v1.ConnectionCloseReason;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Протокол бүрд нэг TCP порт (docs/03). Төлөвгүй: төхөөрөмжийн төлөв холболт дээр л, бүртгэл нь
 * {@link DeviceRegistry}-ийн кэш.
 */
public final class GatewayServer implements AutoCloseable {

  private static final Logger LOG = LoggerFactory.getLogger(GatewayServer.class);

  /** Docs/03: олон төхөөрөмж 1–5 мин тутам heartbeat илгээдэг — 10 мин чимээгүй бол хаана. */
  public static final Duration DEFAULT_IDLE = Duration.ofMinutes(10);

  private final ProtocolPipeline protocols;
  private final Stats stats;
  private final Duration idle;

  private final EventLoopGroup boss =
      new MultiThreadIoEventLoopGroup(1, Transport.ioHandlerFactory());
  private final EventLoopGroup workers =
      new MultiThreadIoEventLoopGroup(Transport.ioHandlerFactory());
  private final ChannelGroup servers = new DefaultChannelGroup(GlobalEventExecutor.INSTANCE);
  private final ChannelGroup clients = new DefaultChannelGroup(GlobalEventExecutor.INSTANCE);
  private final Map<String, Integer> ports = new LinkedHashMap<>();
  private final ScheduledExecutorService probe =
      Executors.newSingleThreadScheduledExecutor(
          r -> Thread.ofPlatform().daemon().name("eventloop-probe").unstarted(r));

  public GatewayServer(
      DeviceRegistry registry, RecordSink sink, Messages messages, Stats stats, Duration idle) {
    this(registry, sink, messages, stats, idle, new CommandQueue(), LogSink.NONE);
  }

  public GatewayServer(
      DeviceRegistry registry,
      RecordSink sink,
      Messages messages,
      Stats stats,
      Duration idle,
      CommandQueue commands,
      LogSink connectionLog) {
    this.protocols = new ProtocolPipeline(registry, sink, messages, stats, commands, connectionLog);
    this.stats = stats;
    this.idle = idle;
  }

  /**
   * Event loop-ийн хоцрогдол (docs/15: event loop-ийн блоклогдсон хугацаа): секунд тутам worker
   * бүрд хоосон task илгээж, гүйцэтгэгдэх хүртэлх хугацааг хэмжинэ. Netty-ийн {@code
   * pendingTasks()} event loop-оос гадна дуудахад тэр loop руу task илгээгээд хугацаагүй хүлээдэг —
   * loop гацсан үед scrape ч гацна. Энэ probe хэзээ ч хүлээхгүй.
   */
  public void bindTo(MeterRegistry registry) {
    Timer delay =
        Timer.builder("gateway.eventloop.delay")
            .description("Worker event loop-д илгээсэн task гүйцэтгэгдэх хүртэлх хугацаа")
            .serviceLevelObjectives(Duration.ofMillis(10), Duration.ofMillis(100))
            .publishPercentileHistogram()
            .minimumExpectedValue(Duration.ofNanos(100_000))
            .maximumExpectedValue(Duration.ofMinutes(1))
            .register(registry);
    var unused =
        probe.scheduleAtFixedRate(
            () -> {
              for (EventExecutor executor : workers) {
                long submitted = System.nanoTime();
                try {
                  executor.execute(
                      () -> delay.record(System.nanoTime() - submitted, TimeUnit.NANOSECONDS));
                } catch (RejectedExecutionException e) {
                  return; // унтарч байна
                }
              }
            },
            1,
            1,
            TimeUnit.SECONDS);
  }

  /** Портыг нээнэ ({@code port == 0} бол санамсаргүй — тестэд). */
  public int bind(ProtocolSpec spec, String host, int port) throws InterruptedException {
    return bind(spec, host, port, false);
  }

  /** {@code reusePort} — {@link Transport#reusePort}. */
  public int bind(ProtocolSpec spec, String host, int port, boolean reusePort)
      throws InterruptedException {
    ServerBootstrap bootstrap =
        new ServerBootstrap()
            .group(boss, workers)
            .channel(Transport.serverSocketChannel())
            .option(ChannelOption.SO_BACKLOG, 4096)
            .childOption(ChannelOption.TCP_NODELAY, true)
            .childOption(ChannelOption.SO_KEEPALIVE, true)
            .childOption(
                ChannelOption.WRITE_BUFFER_WATER_MARK,
                new WriteBufferWaterMark(8 * 1024, 32 * 1024))
            .childHandler(initializer(spec));
    if (reusePort) {
      Transport.reusePort(bootstrap);
    }
    Channel server = bootstrap.bind(host, port).sync().channel();
    servers.add(server);
    int bound = ((InetSocketAddress) server.localAddress()).getPort();
    ports.put(spec.getName(), bound);
    LOG.info("{}: {}:{} ({})", spec.getName(), host, bound, Transport.name());
    return bound;
  }

  public Map<String, Integer> ports() {
    return Map.copyOf(ports);
  }

  private ChannelInitializer<SocketChannel> initializer(ProtocolSpec spec) {
    ChannelHandler counter = new ConnectionCounter(stats, clients);
    return new ChannelInitializer<>() {
      @Override
      protected void initChannel(SocketChannel ch) {
        ch.pipeline()
            .addLast("idle", new IdleStateHandler(idle.toSeconds(), 0, 0, TimeUnit.SECONDS))
            .addLast("count", counter);
        protocols.addTo(ch.pipeline(), spec);
      }
    };
  }

  /**
   * Rolling deploy (docs/11, ADR-0039): шинэ холболт хүлээн авахаа зогсоож, байгаа холболтыг
   * секундэд {@code perSecond}-ээр чөлөөлнө. Ээлжээ хүлээж буй нь хэвийн ажиллана — дахин холбогдох
   * шуурга үүсэхгүй. Дараа нь {@link #shutdown}.
   */
  public void drain(int perSecond) throws InterruptedException {
    if (perSecond <= 0) {
      throw new IllegalArgumentException("perSecond > 0: " + perSecond);
    }
    servers.close().await(5, TimeUnit.SECONDS);
    List<Channel> waiting = new ArrayList<>(clients);
    LOG.info("{} холболтыг секундэд {}-ээр чөлөөлнө", waiting.size(), perSecond);
    long started = System.nanoTime();
    int retired = 0;
    while (retired < waiting.size()) {
      long elapsed = System.nanoTime() - started;
      long due = 1 + elapsed * perSecond / TimeUnit.SECONDS.toNanos(1);
      for (; retired < waiting.size() && retired < due; retired++) {
        waiting.get(retired).pipeline().fireUserEventTriggered(FrameGate.RETIRE);
      }
      Thread.sleep(Math.clamp(1000 / perSecond, 1, 100));
    }
    // Порт хаагдах агшинд орж ирсэн нь (давтан дуудахад нөлөөгүй).
    for (Channel client : clients) {
      client.pipeline().fireUserEventTriggered(FrameGate.RETIRE);
    }
    long deadline = System.nanoTime() + FrameGate.COMMAND_REPLY_WAIT.toNanos();
    while (!clients.isEmpty() && System.nanoTime() - deadline < 0) {
      Thread.sleep(20);
    }
  }

  /**
   * Graceful shutdown (docs/12): шинэ холболт хүлээн авахаа зогсоож, Kafka-гийн баталгааг хүлээж
   * буй фреймүүдийн ACK-ийг явуулаад, үлдсэн холболтыг хаана.
   */
  public void shutdown(Duration timeout) throws InterruptedException {
    probe.shutdownNow();
    servers.close().await(5, TimeUnit.SECONDS);
    // Шинэ фрейм авахгүй: хүлээгдэж буй ACK дууссаны дараа ч уншихыг асаахгүй (FrameGate.DRAINING).
    for (Channel client : clients) {
      client
          .eventLoop()
          .execute(() -> {
            client.attr(FrameGate.DRAINING).set(true);
            client.config().setAutoRead(false);
          });
    }
    long deadline = System.nanoTime() + timeout.toNanos();
    while (stats.inFlight.get() > 0 && System.nanoTime() < deadline) {
      Thread.sleep(20);
    }
    if (stats.inFlight.get() > 0) {
      LOG.warn("{} фреймийн ACK хүлээлгүй хаалаа (төхөөрөмж дахин илгээнэ)", stats.inFlight.get());
    }
    for (Channel client : clients) {
      ConnectionTrack.closing(
          client, ConnectionCloseReason.CONNECTION_CLOSE_REASON_GATEWAY_RESTART);
    }
    clients.close().await(5, TimeUnit.SECONDS);
    List<io.netty.util.concurrent.Future<?>> terminations = new ArrayList<>();
    terminations.add(boss.shutdownGracefully(0, 2, TimeUnit.SECONDS));
    terminations.add(workers.shutdownGracefully(0, 2, TimeUnit.SECONDS));
    for (io.netty.util.concurrent.Future<?> f : terminations) {
      f.await(5, TimeUnit.SECONDS);
    }
  }

  @Override
  public void close() {
    try {
      shutdown(Duration.ofSeconds(10));
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }
  }

  @ChannelHandler.Sharable
  private static final class ConnectionCounter extends ChannelInboundHandlerAdapter {
    private final Stats stats;
    private final ChannelGroup clients;

    ConnectionCounter(Stats stats, ChannelGroup clients) {
      this.stats = stats;
      this.clients = clients;
    }

    @Override
    public void channelActive(ChannelHandlerContext ctx) throws Exception {
      stats.connections.incrementAndGet();
      clients.add(ctx.channel());
      super.channelActive(ctx);
    }

    @Override
    public void channelInactive(ChannelHandlerContext ctx) throws Exception {
      stats.connections.decrementAndGet();
      super.channelInactive(ctx);
    }

    @Override
    public void userEventTriggered(ChannelHandlerContext ctx, Object evt) throws Exception {
      if (evt instanceof IdleStateEvent) {
        ConnectionTrack.closing(
            ctx.channel(), ConnectionCloseReason.CONNECTION_CLOSE_REASON_IDLE_TIMEOUT);
        ctx.close();
        return;
      }
      super.userEventTriggered(ctx, evt);
    }
  }
}
