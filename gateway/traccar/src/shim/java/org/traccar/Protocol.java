package org.traccar;

import io.netty.channel.Channel;
import java.net.SocketAddress;
import org.traccar.model.Command;

/**
 * Nomada shim: Traccar-ийн {@code Protocol}-ийн decoder-уудад хэрэгтэй хэсэг. Командыг gateway
 * илгээдэггүй (M08-ийн дараагийн шат) тул {@link #sendDataCommand} хоосон байж болно.
 */
public interface Protocol {

  String getName();

  default void sendDataCommand(Channel channel, SocketAddress remoteAddress, Command command) {}
}
