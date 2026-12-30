package mn.nomada.gateway.registry;

import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.Collectors;
import mn.nomada.schemas.device.v1.DeviceRegistryEntry;
import org.jspecify.annotations.Nullable;

/**
 * Төхөөрөмжийн бүртгэлийн санах ойн хуулбар (docs/02: gateway-ийн кэш). Эх сурвалж нь compacted
 * {@code device.registry} topic; {@link RegistryLoader} шинэчилнэ. Event loop-оос түгжээгүй уншина.
 */
public final class DeviceRegistry {

  private final ConcurrentHashMap<String, RegisteredDevice> devices = new ConcurrentHashMap<>();
  private final AtomicLong nextInternalId = new AtomicLong(1);

  public @Nullable RegisteredDevice find(String identifier) {
    return devices.get(identifier);
  }

  public int size() {
    return devices.size();
  }

  /** Төхөөрөмж бүртгэлтэй байгууллагууд. */
  public Set<String> tenants() {
    return devices.values().stream().map(RegisteredDevice::tenantId).collect(Collectors.toSet());
  }

  /**
   * Бичлэгийг хэрэглэнэ. {@code entry == null} бол tombstone (устгасан). Хуучин хувилбар (дахин
   * уншсан, дараалал алдагдсан) шинийг дарахгүй.
   */
  public void apply(String identifier, @Nullable DeviceRegistryEntry entry) {
    if (entry == null) {
      devices.remove(identifier);
      return;
    }
    devices.compute(
        identifier,
        (id, old) -> {
          if (old != null && old.version() > entry.getVersion()) {
            return old;
          }
          long internalId = old != null ? old.internalId() : nextInternalId.getAndIncrement();
          return new RegisteredDevice(
              id,
              entry.getTenantId(),
              entry.getUnitId(),
              entry.getProtocol(),
              entry.getActive(),
              entry.getVersion(),
              internalId);
        });
  }
}
