package mn.nomada.gateway.server;

import io.netty.bootstrap.ServerBootstrap;
import io.netty.channel.IoHandlerFactory;
import io.netty.channel.epoll.Epoll;
import io.netty.channel.epoll.EpollIoHandler;
import io.netty.channel.epoll.EpollServerSocketChannel;
import io.netty.channel.nio.NioIoHandler;
import io.netty.channel.socket.ServerSocketChannel;
import io.netty.channel.socket.nio.NioServerSocketChannel;
import io.netty.channel.unix.UnixChannelOption;

/** Linux дээр epoll (docs/15), бусад үед NIO. */
public final class Transport {
  private static final boolean EPOLL = Epoll.isAvailable();

  private Transport() {}

  public static String name() {
    return EPOLL ? "epoll" : "nio";
  }

  public static IoHandlerFactory ioHandlerFactory() {
    return EPOLL ? EpollIoHandler.newFactory() : NioIoHandler.newFactory();
  }

  /**
   * Хоёр процесс нэг портыг зэрэг сонсох (SO_REUSEPORT): нэг серверт шинэ хувилбар хуучнаа орлохдоо
   * холболт татгалзахгүй. Зөвхөн Linux/epoll.
   */
  static void reusePort(ServerBootstrap bootstrap) {
    if (!EPOLL) {
      throw new IllegalStateException("--reuse-port зөвхөн Linux (epoll) дээр ажиллана");
    }
    bootstrap.option(UnixChannelOption.SO_REUSEPORT, true);
  }

  public static Class<? extends ServerSocketChannel> serverSocketChannel() {
    return EPOLL ? EpollServerSocketChannel.class : NioServerSocketChannel.class;
  }
}
