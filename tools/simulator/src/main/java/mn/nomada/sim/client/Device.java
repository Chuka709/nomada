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
import mn.nomada.sim.proto.Fix;
import mn.nomada.sim.proto.Protocol;
import mn.nomada.sim.track.Route;
import org.jspecify.annotations.Nullable;

/**
 * Нэг хиймэл төхөөрөмж. Бүх төлөв нь зөвхөн өөрийн {@link EventLoop} дээр өөрчлөгдөнө (түгжээгүй).
 *
 * <p>Бодит төхөөрөмжийн адил: бичлэгийг хар хайрцагт (буфер) хуримтлуулж, нэг удаад нэг пакет
 * илгээгээд баталгаа хүлээнэ. Баталгаа ирээгүй (timeout, холболт тасарсан) бол пакетын бичлэгүүд
 * буферийн эхэнд буцаж, дахин холбогдоход бүгдийг нь хоослоно — хар хайрцаг хоослох шуурга үүнээс
 * үүснэ. Сервер баталгаа өгдөггүй протоколд (GT06) пакет TCP-д бичигдмэгц хүргэгдсэнд тооцно.
 */
final class Device {
  private final Simulation sim;
  private final SimConfig config;
  private final Protocol protocol;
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
  private final int maxBatch;
  private final SplittableRandom random;

  private final ArrayDeque<Fix> buffer = new ArrayDeque<>();
  private List<Fix> inFlight = List.of();
  private @Nullable Channel channel;
  private Protocol.@Nullable ClientSession session;
  private boolean loggedIn;
  private long sentAtNanos;
  private long sendSeq;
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
    this.protocol = config.protocol();
    this.stats = sim.stats();
    this.loop = loop;
    this.imei = imei;
    this.local = local;
    this.route = route;
    this.maxBatch = Math.min(config.maxBatch(), protocol.maxBatch());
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
    Bootstrap b =
        sim.bootstrap()
            .clone(loop)
            .handler(new ClientHandler(this, protocol.newClientSession(imei)));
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

  void onConnected(Channel ch, Protocol.ClientSession s) {
    channel = ch;
    session = s;
    stats.connects.increment();
    stats.connected.increment();
    sim.channels().add(ch);
    ByteBuf login = ch.alloc().buffer();
    s.writeLogin(login);
    ch.writeAndFlush(login, ch.voidPromise());
    // Ачаалалд орсон gateway TCP-г хүлээж аваад нэвтрэлтэд хариулахгүй байж болно — тэр үед
    // холболтыг тасалж backoff-оор дахин оролдоно (эс бөгөөс төхөөрөмж үүрд «холбогдсон» үлдэнэ).
    ackTimer =
        loop.schedule(
            () -> onLoginTimeout(ch), config.ackTimeout().toMillis(), TimeUnit.MILLISECONDS);
  }

  private void onLoginTimeout(Channel ch) {
    if (current(ch) && !loggedIn) {
      stats.ackTimeouts.increment();
      ch.close();
    }
  }

  /** Тухайн холболтын үйл явдал; хуучин (хаагдсан) холболтынхыг үл тооно. */
  Protocol.Events events(Channel ch) {
    return new Protocol.Events() {
      @Override
      public void loginAccepted() {
        if (current(ch)) {
          cancelAckTimer();
          loggedIn = true;
          backoffMs = 0;
          trySend();
        }
      }

      @Override
      public void loginRejected() {
        if (current(ch)) {
          stats.loginRejected.increment();
          ch.close();
        }
      }

      @Override
      public void acknowledged(int count) {
        if (current(ch)) {
          onAck(ch, count);
        }
      }

      @Override
      public void protocolError() {
        if (current(ch)) {
          stats.ackMismatches.increment();
          ch.close();
        }
      }
    };
  }

  private boolean current(Channel ch) {
    return Objects.equals(channel, ch) && ch.isActive();
  }

  void onDisconnected(Channel ch) {
    if (!Objects.equals(channel, ch)) {
      return;
    }
    channel = null;
    session = null;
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
      // requeueInFlight нь багтаамжаас нэг багц хүртэл илүү болгож болно — хамгийн хуучнаас хаяна.
      while (buffer.size() >= config.bufferCapacity()) {
        buffer.pollFirst();
        stats.dropped.increment();
      }
      buffer.addLast(nextFix(System.currentTimeMillis()));
      stats.generated.increment();
    }
    trySend();
  }

  private void onAck(Channel ch, int count) {
    if (inFlight.isEmpty() || count != inFlight.size()) {
      // Сервер бичлэгийн тоог буруу баталсан — бодит төхөөрөмжийн адил холболтыг тасалж дахин
      // илгээнэ.
      stats.ackMismatches.increment();
      ch.close();
      return;
    }
    complete(count, true);
  }

  private void complete(int count, boolean serverAck) {
    cancelAckTimer();
    stats.acked.add(count);
    if (serverAck) {
      stats.recordAckLatency(System.nanoTime() - sentAtNanos);
    }
    inFlight = List.of();
    trySend();
  }

  private void trySend() {
    Channel ch = channel;
    Protocol.ClientSession s = session;
    if (ch == null || s == null || !loggedIn || !inFlight.isEmpty() || buffer.isEmpty()) {
      return;
    }
    int n = Math.min(buffer.size(), maxBatch);
    List<Fix> batch = new ArrayList<>(n);
    for (int i = 0; i < n; i++) {
      batch.add(buffer.removeFirst());
    }
    inFlight = batch;
    long seq = ++sendSeq;
    ByteBuf packet = ch.alloc().buffer();
    s.writeData(packet, batch);
    sentAtNanos = System.nanoTime();
    stats.packetsSent.increment();
    ackTimer =
        loop.schedule(this::onAckTimeout, config.ackTimeout().toMillis(), TimeUnit.MILLISECONDS);
    if (protocol.serverAcknowledgesData()) {
      ch.writeAndFlush(packet, ch.voidPromise());
    } else {
      ch.writeAndFlush(packet)
          .addListener(
              (ChannelFutureListener)
                  f -> {
                    if (f.isSuccess() && current(ch) && seq == sendSeq && !inFlight.isEmpty()) {
                      complete(n, false);
                    }
                  });
    }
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

  private Fix nextFix(long nowMs) {
    double traveled = speedMps * (nowMs - sim.startMillis()) / 1000.0;
    Route.Position p = route.at(offsetMeters + traveled);
    return new Fix(
        nowMs,
        p.lat(),
        p.lon(),
        1_350,
        p.heading(),
        speedKmh,
        satellites,
        true,
        voltageMv,
        (long) traveled,
        gsmSignal);
  }
}
