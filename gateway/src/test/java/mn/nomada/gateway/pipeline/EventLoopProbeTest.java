package mn.nomada.gateway.pipeline;

import static org.junit.jupiter.api.Assertions.assertTrue;

import io.micrometer.core.instrument.Timer;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Duration;
import java.util.concurrent.TimeUnit;
import mn.nomada.gateway.Stats;
import mn.nomada.gateway.registry.DeviceRegistry;
import mn.nomada.gateway.server.GatewayServer;
import org.junit.jupiter.api.Test;

/** {@code gateway_eventloop_delay}: секунд тутам worker бүрийг хэмжиж, унтрахад зогсоно. */
class EventLoopProbeTest {

  @Test
  void measuresEveryWorkerAndStopsOnShutdown() throws Exception {
    SimpleMeterRegistry registry = new SimpleMeterRegistry();
    GatewayServer server =
        new GatewayServer(
            new DeviceRegistry(),
            new FakeSink(),
            new Messages("dc1", "test", "v"),
            new Stats(),
            GatewayServer.DEFAULT_IDLE);
    server.bindTo(registry);
    Timer delay = registry.get("gateway.eventloop.delay").timer();
    long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
    while (delay.count() < 2 && System.nanoTime() < deadline) {
      Thread.sleep(100);
    }
    assertTrue(delay.count() >= 2, "probe ажиллаагүй: " + delay.count());
    // Сул event loop: хоосон task мс-ээс бага хугацаанд гүйцэтгэгдэнэ.
    assertTrue(
        delay.max(TimeUnit.MILLISECONDS) < 1000, "delay " + delay.max(TimeUnit.MILLISECONDS));

    server.shutdown(Duration.ofSeconds(5));
    long after = delay.count();
    Thread.sleep(1500);
    assertTrue(delay.count() == after, "унтарсны дараа хэмжсээр байна");
  }
}
