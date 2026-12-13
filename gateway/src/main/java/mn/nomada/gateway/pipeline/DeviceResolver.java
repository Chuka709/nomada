package mn.nomada.gateway.pipeline;

import io.netty.channel.Channel;
import io.netty.util.AttributeKey;
import java.net.SocketAddress;
import mn.nomada.gateway.registry.DeviceRegistry;
import mn.nomada.gateway.registry.RegisteredDevice;
import mn.nomada.schemas.telemetry.v1.UndecodedReason;
import org.jspecify.annotations.Nullable;
import org.traccar.Protocol;
import org.traccar.session.ConnectionManager;
import org.traccar.session.DeviceSession;

/**
 * Traccar-ийн decoder IMEI-ээр сесс асуухад {@link DeviceRegistry}-ээс хайна. Татгалзсан шалтгааныг
 * холболтод тэмдэглэж, {@link FrameGate} пакетыг {@code raw.undecoded} руу явуулна.
 */
final class DeviceResolver implements ConnectionManager.Resolver {

  record Rejection(String identifier, UndecodedReason reason) {}

  static final AttributeKey<Rejection> REJECTION = AttributeKey.valueOf("nomada.rejection");

  private final DeviceRegistry registry;

  DeviceResolver(DeviceRegistry registry) {
    this.registry = registry;
  }

  @Override
  public @Nullable DeviceSession resolve(
      Protocol protocol, @Nullable Channel channel, SocketAddress remote, String uniqueId) {
    RegisteredDevice device = registry.find(uniqueId);
    if (device == null) {
      reject(channel, uniqueId, UndecodedReason.UNDECODED_REASON_UNKNOWN_DEVICE);
      return null;
    }
    if (!device.active()) {
      reject(channel, uniqueId, UndecodedReason.UNDECODED_REASON_INACTIVE_DEVICE);
      return null;
    }
    if (channel != null) {
      channel.attr(REJECTION).set(null); // олон IMEI-ээс аль нэг нь танигдсан
    }
    // model: registry-д одоохондоо байхгүй — Traccar null-ийг «тодорхойгүй загвар» гэж үзнэ.
    return new DeviceSession(device.internalId(), uniqueId, null, protocol, channel, remote);
  }

  private static void reject(@Nullable Channel channel, String uniqueId, UndecodedReason reason) {
    if (channel != null) {
      channel.attr(REJECTION).set(new Rejection(uniqueId, reason));
    }
  }
}
