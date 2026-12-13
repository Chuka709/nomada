package mn.nomada.sim.client;

import io.netty.bootstrap.Bootstrap;
import io.netty.buffer.ByteBuf;
import io.netty.channel.Channel;
import io.netty.channel.ChannelFutureListener;
import io.netty.channel.EventLoop;
import io.netty.util.concurrent.ScheduledFuture;
import java.net.InetSocketAddress;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.SplittableRandom;
import java.util.concurrent.TimeUnit;
import mn.nomada.sim.teltonika.AvlRecord;
import mn.nomada.sim.teltonika.AvlRecord.IoValue;
import mn.nomada.sim.teltonika.TeltonikaCodec;
import mn.nomada.sim.track.Route;
import org.jspecify.annotations.Nullable;

/**
 * Нэг хиймэл төхөөрөмж. Бүх төлөв нь зөвхөн өөрийн {@link EventLoop} дээр өөрчлөгдөнө (түгжээгүй).
 *
 * <p>Бодит төхөөрөмжийн адил: бичлэгийг хар хайрцагт (буфер) хуримтлуулж, нэг удаад нэг пакет
 * илгээгээд ACK хүлээнэ. ACK ирээгүй (timeout, холболт тасарсан) бол пакетын бичлэгүүд буферийн
 * эхэнд буцаж, дахин холбогдоход бүгдийг нь хоослоно — хар хайрцаг хоослох шуурга үүнээс үүснэ.
 */
final class Device {
  private final Simulation sim;
  private final SimConfig config;
  private final Stats stats;
  private final EventLoop loop;
  private final String imei;
  private final @Nullable InetSocketAddress local;
  private final Route route;
  private final double offsetMeters;
  private final double speedMps;
  private final int speedKmh;
  private final int satellites;
  private final int gsmSignal;
  private final int voltageMv;
  private final SplittableRandom random;

  private final ArrayDeque<AvlRecord> buffer = new ArrayDeque<>();
  private List<AvlRecord> inFlight = List.of();
  private @Nullable Channel channel;
  private boolean loggedIn;
  private long sentAtNanos;
  private @Nullable ScheduledFuture<?> ackTimer;
  private long backoffMs;

  Device(
      Simulation sim,
      EventLoop loop,
      int index,
      String imei,
      @Nullable InetSocketAddress local,
      Route route) {
    this.sim = sim;
    this.config = sim.config();
    this.stats = sim.stats();
    this.loop = loop;
    this.imei = imei;
    this.local = local;
    this.route = route;
    this.random = new SplittableRandom(config.seed() ^ (index * 0x9E3779B97F4A7C15L));
    this.offsetMeters = random.nextDouble(route.lengthMeters() * 2);
    this.speedKmh = 20 + random.nextInt(71); // 20–90 км/ц
    this.speedMps = speedKmh / 3.6;
    this.satellites = 8 + random.nextInt(6);
    this.gsmSignal = 2 + random.nextInt(4);
    this.voltageMv = 12_400 + random.nextInt(1_800);
  }

  EventLoop loop() {
    return loop;
  }

  long randomPhase(long bound) {
    return random.nextLong(bound);
  }

  void connect() {
    if (!sim.running()) {
      return;
    }
    Bootstrap b = sim.bootstrap().clone(loop).handler(new TeltonikaClientHandler(this));
    var future = local == null ? b.connect(sim.remote()) : b.connect(sim.remote(), local);
    future.addListener(
        (ChannelFutureListener)
            f -> {
              if (!f.isSuccess()) {
                stats.connectFailures.increment();
                scheduleReconnect();
              }
            });
  }

  void onConnected(Channel ch) {
    channel = ch;
    stats.connects.increment();
    stats.connected.increment();
    sim.channels().add(ch);
    ByteBuf login = ch.alloc().buffer(2 + imei.length());
    TeltonikaCodec.writeLogin(login, imei);
    ch.writeAndFlush(login, ch.voidPromise());
  }

  void onLoginAccepted() {
    loggedIn = true;
    backoffMs = 0;
    trySend();
  }

  void onLoginRejected() {
    stats.loginRejected.increment();
  }

  void onDisconnected(Channel ch) {
    if (!Objects.equals(channel, ch)) {
      return;
    }
    channel = null;
    loggedIn = false;
    stats.connected.decrement();
    if (sim.running()) { // симулятор өөрөө хааж байгааг тасралтад тооцохгүй
      stats.disconnects.increment();
    }
    cancelAckTimer();
    requeueInFlight();
    scheduleReconnect();
  }

  /** Тогтмол давтамжаар: шинэ бичлэг үүсгээд (үүсгэлт идэвхтэй бол) илгээхийг оролдоно. */
  void tick() {
    if (sim.generating()) {
      if (buffer.size() >= config.bufferCapacity()) {
        buffer.pollFirst();
        stats.dropped.increment();
      }
      buffer.addLast(nextRecord(System.currentTimeMillis()));
      stats.generated.increment();
    }
    trySend();
  }

  void onAck(int count) {
    Channel ch = channel;
    if (ch == null) {
      return;
    }
    if (inFlight.isEmpty() || count != inFlight.size()) {
      // Сервер бичлэгийн тоог буруу баталсан — бодит төхөөрөмжийн адил холболтыг тасалж дахин
      // илгээнэ.
      stats.ackMismatches.increment();
      ch.close();
      return;
    }
    cancelAckTimer();
    stats.acked.add(count);
    stats.recordAckLatency(System.nanoTime() - sentAtNanos);
    inFlight = List.of();
    trySend();
  }

  private void trySend() {
    Channel ch = channel;
    if (ch == null || !loggedIn || !inFlight.isEmpty() || buffer.isEmpty()) {
      return;
    }
    int n = Math.min(buffer.size(), config.maxBatch());
    List<AvlRecord> batch = new ArrayList<>(n);
    for (int i = 0; i < n; i++) {
      batch.add(buffer.removeFirst());
    }
    inFlight = batch;
    ByteBuf packet = ch.alloc().buffer();
    TeltonikaCodec.writeAvl(packet, config.codec(), batch);
    sentAtNanos = System.nanoTime();
    ch.writeAndFlush(packet, ch.voidPromise());
    stats.packetsSent.increment();
    ackTimer =
        loop.schedule(this::onAckTimeout, config.ackTimeout().toMillis(), TimeUnit.MILLISECONDS);
  }

  private void onAckTimeout() {
    Channel ch = channel;
    if (ch != null && !inFlight.isEmpty()) {
      stats.ackTimeouts.increment();
      ch.close();
    }
  }

  private void requeueInFlight() {
    for (int i = inFlight.size() - 1; i >= 0; i--) {
      buffer.addFirst(inFlight.get(i));
    }
    inFlight = List.of();
  }

  private void cancelAckTimer() {
    ScheduledFuture<?> t = ackTimer;
    if (t != null) {
      t.cancel(false);
      ackTimer = null;
    }
  }

  private void scheduleReconnect() {
    if (!sim.running()) {
      return;
    }
    long min = config.reconnectMin().toMillis();
    backoffMs = backoffMs == 0 ? min : Math.min(backoffMs * 2, config.reconnectMax().toMillis());
    long delay = backoffMs / 2 + random.nextLong(backoffMs / 2 + 1); // jitter: шуургыг тараана
    loop.schedule(this::connect, delay, TimeUnit.MILLISECONDS);
  }

  private AvlRecord nextRecord(long nowMs) {
    double traveled = speedMps * (nowMs - sim.startMillis()) / 1000.0;
    Route.Position p = route.at(offsetMeters + traveled);
    List<IoValue> io =
        List.of(
            new IoValue(1, 239, 1), // ignition
            new IoValue(1, 240, 1), // movement
            new IoValue(1, 21, gsmSignal),
            new IoValue(2, 66, voltageMv), // гадаад тэжээл, мВ
            new IoValue(4, 16, (long) traveled)); // нийт гүйлт, м
    return new AvlRecord(
        nowMs,
        0,
        (int) Math.round(p.lon() * 1e7),
        (int) Math.round(p.lat() * 1e7),
        1_350,
        p.heading(),
        satellites,
        speedKmh,
        0,
        io.size(),
        io,
        List.of());
  }
}
