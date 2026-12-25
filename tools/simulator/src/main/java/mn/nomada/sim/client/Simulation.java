package mn.nomada.sim.client;

import io.netty.bootstrap.Bootstrap;
import io.netty.channel.ChannelOption;
import io.netty.channel.EventLoop;
import io.netty.channel.EventLoopGroup;
import io.netty.channel.MultiThreadIoEventLoopGroup;
import io.netty.channel.group.ChannelGroup;
import io.netty.channel.group.DefaultChannelGroup;
import io.netty.util.concurrent.GlobalEventExecutor;
import java.io.PrintStream;
import java.net.InetSocketAddress;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import mn.nomada.sim.net.Transport;
import mn.nomada.sim.track.Imei;
import mn.nomada.sim.track.Route;
import mn.nomada.sim.track.Routes;
import org.HdrHistogram.Histogram;

/**
 * N төхөөрөмжийг gateway руу холбож, {@code interval} тутам бичлэг илгээнэ. {@code duration}
 * дуусахад (эсвэл {@link #requestStop()}) үүсгэлтийг зогсоож, хар хайрцгуудыг хоослоод дүн гаргана.
 */
public final class Simulation {
  /**
   * Нэг эх IP-ээс нэг (host, port) руу нээх боломжтой холболтын ойролцоо дээд тоо (ephemeral порт).
   */
  public static final int CONNECTIONS_PER_SOURCE_IP = 28_000;

  private final SimConfig config;
  private final PrintStream log;
  private final Stats stats = new Stats();
  private final CountDownLatch stopRequested = new CountDownLatch(1);
  private final ChannelGroup channels = new DefaultChannelGroup(GlobalEventExecutor.INSTANCE);
  private final InetSocketAddress remote;
  private final EventLoopGroup group;
  private final Bootstrap bootstrap;
  private volatile boolean generating = true;
  private volatile boolean running = true;
  private volatile long startMillis;

  public Simulation(SimConfig config, PrintStream log) {
    this.config = config;
    this.log = log;
    this.remote = new InetSocketAddress(config.host(), config.port());
    this.group = new MultiThreadIoEventLoopGroup(0, Transport.ioHandlerFactory());
    this.bootstrap =
        Transport.sharePorts(new Bootstrap())
            .group(group)
            .channel(Transport.socketChannel())
            .option(ChannelOption.TCP_NODELAY, true)
            .option(ChannelOption.SO_KEEPALIVE, true)
            .option(ChannelOption.CONNECT_TIMEOUT_MILLIS, 10_000);
  }

  SimConfig config() {
    return config;
  }

  Stats stats() {
    return stats;
  }

  Bootstrap bootstrap() {
    return bootstrap;
  }

  InetSocketAddress remote() {
    return remote;
  }

  ChannelGroup channels() {
    return channels;
  }

  boolean generating() {
    return generating;
  }

  boolean running() {
    return running;
  }

  long startMillis() {
    return startMillis;
  }

  /** Үүсгэлтийг одоо зогсоож, хоослох шат руу шилжинэ (Ctrl-C). */
  public void requestStop() {
    stopRequested.countDown();
  }

  public Report run() throws InterruptedException {
    int sources = Math.max(1, config.sourceAddresses().size());
    if (config.count() > (long) sources * CONNECTIONS_PER_SOURCE_IP) {
      log.printf(
          "АНХААР: %d холболтод %d эх IP хангалтгүй байж магадгүй (IP тутамд ~%d) — --source-ips%n",
          config.count(), sources, CONNECTIONS_PER_SOURCE_IP);
    }
    log.printf(
        "Симулятор: %d төхөөрөмж → %s:%d, протокол %s%s, горим %s, давтамж %s, хугацаа %s,"
            + " transport=%s%n",
        config.count(),
        config.host(),
        config.port(),
        config.protocol().name(),
        config.protocol().serverAcknowledgesData()
            ? ""
            : " (сервер өгөгдлийг баталгаажуулдаггүй — «ACK» = TCP-д бичигдсэн)",
        describe(config.scenario()),
        human(config.interval()),
        config.duration().isZero() ? "зогсоох хүртэл" : human(config.duration()),
        Transport.name());

    long startNanos = System.nanoTime();
    startMillis = System.currentTimeMillis();
    List<Device> devices = start();
    Disruption disruption = new Disruption(devices);
    if (config.scenario().mode().disrupts()) {
      group
          .next()
          .schedule(disruption::begin, config.scenario().at().toMillis(), TimeUnit.MILLISECONDS);
    }

    long reportNanos = config.reportEvery().toNanos();
    long generateUntil =
        config.duration().isZero() ? Long.MAX_VALUE : startNanos + config.duration().toNanos();
    while (true) {
      long remaining = generateUntil - System.nanoTime();
      if (remaining <= 0
          || stopRequested.await(Math.min(remaining, reportNanos), TimeUnit.NANOSECONDS)) {
        break;
      }
      progress(startNanos);
    }

    generating = false;
    log.printf(
        "Үүсгэлт зогслоо; хар хайрцгийг хоослож байна (%s хүртэл)...%n",
        human(config.drainTimeout()));
    long drainUntil = System.nanoTime() + config.drainTimeout().toNanos();
    long nextReport = System.nanoTime() + reportNanos;
    while (stats.buffered() > 0 && System.nanoTime() < drainUntil) {
      Thread.sleep(50);
      if (System.nanoTime() >= nextReport) {
        progress(startNanos);
        nextReport += reportNanos;
      }
    }

    progress(startNanos); // холболтыг хаахаас өмнө — эцсийн мөр бодит төлөвийг харуулна
    running = false;
    channels.close().awaitUninterruptibly(10, TimeUnit.SECONDS);
    group.shutdownGracefully(0, 1, TimeUnit.SECONDS).awaitUninterruptibly(10, TimeUnit.SECONDS);
    return report(startNanos, disruption);
  }

  /**
   * {@code blackbox}/{@code storm}: {@code share} хэсгийн төхөөрөмжийг нэг зэрэг тасалж, сүлжээ
   * сэргэснээс хойш бүгд дахин холбогдох, тэр мөч хүртэлх бичлэг бүгд баталгаажих хугацааг хэмжинэ.
   */
  private final class Disruption {
    private final List<Device> devices;
    private volatile int affected;
    private volatile long restoredNanos;
    private volatile long reconnectMs = -1;
    private volatile long flushMs = -1;

    Disruption(List<Device> devices) {
      this.devices = devices;
    }

    void begin() {
      Scenario sc = config.scenario();
      int n = (int) Math.round(devices.size() * sc.share());
      affected = n;
      long outageMs = sc.outage().toMillis();
      log.printf(
          "%s: %d төхөөрөмж тасарлаа%s%n",
          sc.mode().cliName(),
          n,
          outageMs > 0
              ? ", " + human(sc.outage()) + " сүлжээгүй"
              : " — тэр дороо дахин холбогдоно");
      if (n == 0) {
        return; // хамрагдах төхөөрөмжгүй — хэмжилт -1 хэвээр
      }
      for (int i = 0; i < n; i++) {
        Device d = devices.get(i);
        d.loop().execute(() -> d.disrupt(outageMs));
      }
      group.next().schedule(this::restored, outageMs, TimeUnit.MILLISECONDS);
    }

    private void restored() {
      restoredNanos = System.nanoTime();
      group.next().schedule(this::poll, 20, TimeUnit.MILLISECONDS);
    }

    private void poll() {
      long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - restoredNanos);
      if (reconnectMs < 0 && stats.rejoined.sum() >= affected) {
        reconnectMs = elapsedMs;
        log.printf(
            "%s: тасарсан %d төхөөрөмж бүгд %d мс-д дахин нэвтэрлээ%n",
            config.scenario().mode().cliName(), affected, reconnectMs);
      }
      if (flushMs < 0 && stats.flushed.sum() >= affected) {
        flushMs = elapsedMs;
        log.printf(
            "%s: тасарсан бүх төхөөрөмж хар хайрцгаа %d мс-д хоосоллоо%n",
            config.scenario().mode().cliName(), flushMs);
      }
      if ((reconnectMs < 0 || flushMs < 0) && running) {
        group.next().schedule(this::poll, 20, TimeUnit.MILLISECONDS);
      }
    }
  }

  private List<Device> start() {
    List<Route> routes = Routes.BUILT_IN;
    List<Device> devices = new ArrayList<>(config.count());
    long intervalMs = config.interval().toMillis();
    for (int i = 0; i < config.count(); i++) {
      EventLoop loop = group.next();
      InetSocketAddress local =
          config.sourceAddresses().isEmpty()
              ? null
              : new InetSocketAddress(
                  config.sourceAddresses().get(i % config.sourceAddresses().size()), 0);
      Device d =
          new Device(
              this, loop, i, Imei.of(config.imeiBase(), i), local, routes.get(i % routes.size()));
      devices.add(d);
    }
    for (int i = 0; i < devices.size(); i++) {
      Device d = devices.get(i);
      long connectAtMs = i * 1000L / config.rampPerSecond();
      d.loop().schedule(d::connect, connectAtMs, TimeUnit.MILLISECONDS);
      // Үүсгэлт холболтоос үл хамаарна: холбогдоогүй үед хар хайрцагт хуримтлагдана.
      d.loop()
          .scheduleAtFixedRate(
              d::tick, connectAtMs + d.randomPhase(intervalMs), intervalMs, TimeUnit.MILLISECONDS);
    }
    return devices;
  }

  private void progress(long startNanos) {
    Histogram h = stats.interval();
    String latency =
        config.protocol().serverAcknowledgesData()
            ? String.format(
                "ACK p50 %s p99 %s max %s",
                ms(h.getValueAtPercentile(50)), ms(h.getValueAtPercentile(99)), ms(h.getMaxValue()))
            : "ACK хугацаа — (сервер баталгаажуулдаггүй)";
    log.printf(
        "[%5ds] холболт %d/%d | үүссэн %d, ACK %d, буфер %d, хаягдсан %d | %s"
            + " | тасралт %d, timeout %d%n",
        TimeUnit.NANOSECONDS.toSeconds(System.nanoTime() - startNanos),
        stats.connected.sum(),
        config.count(),
        stats.generated.sum(),
        stats.acked.sum(),
        stats.buffered(),
        stats.dropped.sum(),
        latency,
        stats.disconnects.sum(),
        stats.ackTimeouts.sum());
  }

  /** {@code 500ms}, {@code 10s}, {@code 5m}, {@code 24h} — CLI-ийн оролттой ижил хэлбэр. */
  static String human(Duration d) {
    long ms = d.toMillis();
    if (ms % 3_600_000 == 0 && ms > 0) {
      return ms / 3_600_000 + "h";
    }
    if (ms % 60_000 == 0 && ms > 0) {
      return ms / 60_000 + "m";
    }
    return ms % 1_000 == 0 ? ms / 1_000 + "s" : ms + "ms";
  }

  private static String describe(Scenario sc) {
    int pct = (int) Math.round(sc.share() * 100);
    return switch (sc.mode()) {
      case NORMAL -> "normal";
      case BLACKBOX ->
          String.format(
              "blackbox (%s-д %d%% төхөөрөмж %s сүлжээгүй)",
              human(sc.at()), pct, human(sc.outage()));
      case STORM -> String.format("storm (%s-д %d%% төхөөрөмж нэг зэрэг)", human(sc.at()), pct);
      case LATE -> String.format("late (%d%% бичлэг %s хүртэл хоцорсон)", pct, human(sc.lateBy()));
      case MALFORMED -> String.format("malformed (%d%% пакет CRC эвдэрсэн)", pct);
    };
  }

  private static String ms(long micros) {
    return String.format("%.1fms", micros / 1000.0);
  }

  private Report report(long startNanos, Disruption disruption) {
    Histogram total = stats.total();
    return new Report(
        config.protocol().name(),
        config.scenario().mode().cliName(),
        config.protocol().serverAcknowledgesData(),
        Transport.name(),
        config.count(),
        TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNanos),
        stats.generated.sum(),
        stats.acked.sum(),
        stats.buffered(),
        stats.dropped.sum(),
        stats.packetsSent.sum(),
        stats.connects.sum(),
        stats.connectFailures.sum(),
        stats.disconnects.sum(),
        stats.ackTimeouts.sum(),
        stats.ackMismatches.sum(),
        stats.loginRejected.sum(),
        total.getValueAtPercentile(50),
        total.getValueAtPercentile(99),
        total.getMaxValue(),
        stats.late.sum(),
        stats.malformedSent.sum(),
        stats.malformedAccepted.sum(),
        stats.malformedRejected.sum(),
        stats.malformedUnanswered.sum(),
        stats.disrupted.sum(),
        disruption.reconnectMs,
        disruption.flushMs);
  }
}
