package org.traccar.session;

import io.netty.channel.Channel;
import io.netty.util.AttributeKey;
import java.net.SocketAddress;
import java.util.Date;

/**
 * Nomada shim: Traccar-ийн сан, кэштэй {@code ConnectionManager}-ийн оронд. Төхөөрөмжийг
 * gateway-ийн {@link Resolver} (device.registry-ийн кэш) танина; сессийг холболтын атрибутад
 * хадгална. Танигдаагүй бол {@code null} — decoder нэвтрэлтийг татгалзаж, өгөгдлийг ACK-гүй орхино.
 */
public class ConnectionManager {

  /** IMEI-ээс сесс үүсгэнэ; танигдаагүй/идэвхгүй бол {@code null}. */
  @FunctionalInterface
  public interface Resolver {
    DeviceSession resolve(
        org.traccar.Protocol protocol, Channel channel, SocketAddress remote, String uniqueId);
  }

  public static final AttributeKey<DeviceSession> SESSION =
      AttributeKey.valueOf("nomada.traccar.session");

  private final Resolver resolver;

  public ConnectionManager(Resolver resolver) {
    this.resolver = resolver;
  }

  public DeviceSession getDeviceSession(
      org.traccar.Protocol protocol,
      Channel channel,
      SocketAddress remoteAddress,
      String... uniqueIds) {
    DeviceSession current = channel != null ? channel.attr(SESSION).get() : null;
    // Decoder заримдаа байхгүй талбарыг (Wialon: «imei#D#» биш «#D#») null-оор дамжуулна.
    uniqueIds =
        java.util.Arrays.stream(uniqueIds)
            .filter(id -> id != null && !id.isEmpty())
            .toArray(String[]::new);
    if (uniqueIds.length == 0) {
      return current;
    }
    for (String uniqueId : uniqueIds) {
      if (current != null && current.getUniqueId().equals(uniqueId)) {
        return current;
      }
    }
    for (String uniqueId : uniqueIds) {
      DeviceSession session =
          resolver.resolve(protocol, channel, remoteAddress, uniqueId);
      if (session != null) {
        if (channel != null) {
          channel.attr(SESSION).set(session);
        }
        return session;
      }
    }
    // Шинэ (танигдаагүй) IMEI-ээр нэвтрэх гэсэн: өмнөх сессийн төхөөрөмжид хамааруулахгүй.
    if (channel != null) {
      channel.attr(SESSION).set(null);
    }
    return null;
  }

  /** Холболтгүй (deviceId-аар) сесс хайх — командын дараалалд л хэрэгтэй, одоохондоо байхгүй. */
  public DeviceSession getDeviceSession(long deviceId) {
    return null;
  }

  public void updateDevice(long deviceId, String status, Date time) {}
}
