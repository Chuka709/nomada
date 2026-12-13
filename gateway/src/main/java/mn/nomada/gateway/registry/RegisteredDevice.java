package mn.nomada.gateway.registry;

/**
 * {@code device.registry}-ийн нэг бичлэг, gateway-ийн кэшид.
 *
 * @param internalId Traccar-ийн {@code deviceId} (long) — процессын дотоод, тогтворгүй дугаар
 */
public record RegisteredDevice(
    String identifier,
    String tenantId,
    String unitId,
    String protocol,
    boolean active,
    long version,
    long internalId) {}
