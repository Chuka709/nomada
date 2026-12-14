package mn.nomada.sim.sink;

import io.netty.bootstrap.ServerBootstrap;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandler;
import io.netty.channel.ChannelInitializer;
import io.netty.channel.ChannelOption;
import io.netty.channel.EventLoopGroup;
import io.netty.channel.MultiThreadIoEventLoopGroup;
import io.netty.channel.socket.SocketChannel;
import io.netty.handler.timeout.ReadTimeoutHandler;
import java.net.InetSocketAddress;
import java.util.concurrent.TimeUnit;
import mn.nomada.sim.net.Transport;
import mn.nomada.sim.proto.Protocol;
import org.jspecify.annotations.Nullable;

/**
 * Gateway-гүйгээр симуляторыг end-to-end ажиллуулах туршилтын сервер (нэг протокол, нэг порт).
 * Протоколын ACK-ийг шууд буцаана.
 *
 * <p><b>Gateway биш:</b> Kafka-д бичихгүй, ACK-ийг хүлээлгүй өгнө (CLAUDE.md дүрэм 2 нь жинхэнэ
 * gateway-д хамаарна). Зөвхөн симулятор, сүлжээ, OS-ийн хязгаарыг шалгахад.
 */
public final class SinkServer implements AutoCloseable {
  private final String host;
  private final int port;
  private final Protocol protocol;
  private final SinkStats stats = new SinkStats();
  private final EventLoopGroup boss =
      new MultiThreadIoEventLoopGroup(1, Transport.ioHandlerFactory());
  private final EventLoopGroup workers =
      new MultiThreadIoEventLoopGroup(0, Transport.ioHandlerFactory());
  private @Nullable Channel server;

  public SinkServer(String host, int port, Protocol protocol) {
    this.host = host;
    this.port = port;
    this.protocol = protocol;
    newHandler(); // дэмжигдээгүй протоколыг bind хийхээс өмнө илрүүлнэ
  }

  public SinkStats stats() {
    return stats;
  }

  public Protocol protocol() {
    return protocol;
  }

  private ChannelHandler newHandler() {
    String name = protocol.name();
    if (name.startsWith("teltonika")) {
      return new TeltonikaSinkHandler(stats); // Codec 8 ба 8E хоёуланг хүлээн авна
    }
    if (name.startsWith("meitrack")) {
      return new MeitrackSinkHandler(stats); // AAA ба CCC
    }
    if (name.startsWith("fifotrack")) {
      return new FifotrackSinkHandler(stats); // A01 ба A03
    }
    return switch (name) {
      case "gt06" -> new Gt06SinkHandler(stats);
      case "wialon" -> new WialonSinkHandler(stats);
      case "h02" -> new H02SinkHandler(stats);
      case "gps103" -> new Gps103SinkHandler(stats);
      case "ruptela" -> new RuptelaSinkHandler(stats);
      default -> throw new IllegalArgumentException("Sink: протокол дэмжигдээгүй " + name);
    };
  }

  /** Сонсож эхэлнэ; холбогдсон портыг буцаана ({@code port = 0} бол OS сонгоно). */
  public int start() throws InterruptedException {
    Channel ch =
        new ServerBootstrap()
            .group(boss, workers)
            .channel(Transport.serverSocketChannel())
            .option(ChannelOption.SO_BACKLOG, 8192)
            .option(ChannelOption.SO_REUSEADDR, true)
            .childOption(ChannelOption.TCP_NODELAY, true)
            .childHandler(
                new ChannelInitializer<SocketChannel>() {
                  @Override
                  protected void initChannel(SocketChannel c) {
                    c.pipeline()
                        .addLast(new ReadTimeoutHandler(5, TimeUnit.MINUTES))
                        .addLast(newHandler());
                  }
                })
            .bind(host, port)
            .sync()
            .channel();
    server = ch;
    return ((InetSocketAddress) ch.localAddress()).getPort();
  }

  @Override
  public void close() {
    Channel ch = server;
    if (ch != null) {
      ch.close().awaitUninterruptibly(5, TimeUnit.SECONDS);
    }
    workers.shutdownGracefully(0, 1, TimeUnit.SECONDS).awaitUninterruptibly(10, TimeUnit.SECONDS);
    boss.shutdownGracefully(0, 1, TimeUnit.SECONDS).awaitUninterruptibly(10, TimeUnit.SECONDS);
  }
}
