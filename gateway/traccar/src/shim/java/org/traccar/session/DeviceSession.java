package org.traccar.session;

import io.netty.channel.Channel;
import java.net.SocketAddress;
import java.util.HashMap;
import java.util.Map;
import org.traccar.Protocol;

/**
 * Nomada shim: холболт дээрх төхөөрөмжийн сесс. Traccar-ийнхтэй ижил API (decoder-уудын ашигладаг
 * хэсэг); {@code deviceId} нь gateway-ийн дотоод дугаар, tenant/unit-ийг gateway өөрөө барина.
 */
public class DeviceSession {

  public static final String KEY_TIMEZONE = "timezone";

  private final long deviceId;
  private final String uniqueId;
  private final String model;
  private final Protocol protocol;
  private final Channel channel;
  private final SocketAddress remoteAddress;
  private final Map<String, Object> locals = new HashMap<>();

  public DeviceSession(
      long deviceId,
      String uniqueId,
      String model,
      Protocol protocol,
      Channel channel,
      SocketAddress remoteAddress) {
    this.deviceId = deviceId;
    this.uniqueId = uniqueId;
    this.model = model;
    this.protocol = protocol;
    this.channel = channel;
    this.remoteAddress = remoteAddress;
  }

  public long getDeviceId() {
    return deviceId;
  }

  public String getUniqueId() {
    return uniqueId;
  }

  public String getModel() {
    return model;
  }

  public Protocol getProtocol() {
    return protocol;
  }

  public Channel getChannel() {
    return channel;
  }

  public SocketAddress getRemoteAddress() {
    return remoteAddress;
  }

  /**
   * Traccar-ийн командын дарааллыг ашиглахгүй: gateway өөрөө илгээнэ ({@code CommandDelivery},
   * ADR-0015).
   */
  public boolean supportsLiveCommands() {
    return false;
  }

  public boolean contains(String key) {
    return locals.containsKey(key);
  }

  public void set(String key, Object value) {
    if (value != null) {
      locals.put(key, value);
    } else {
      locals.remove(key);
    }
  }

  @SuppressWarnings("unchecked")
  public <T> T get(String key) {
    return (T) locals.get(key);
  }
}
