package org.traccar.model;

/**
 * Nomada shim: {@code BaseProtocolDecoder}-ийн төлвийн тогтмол ба {@code BaseProtocolEncoder}-ийн
 * compile-д хэрэгтэй getter-ууд. Gateway-д Traccar-ийн төхөөрөмжийн кэш байхгүй (CacheManager).
 */
public final class Device {

  public static final String STATUS_ONLINE = "online";

  private final String uniqueId;
  private final String model;

  public Device(String uniqueId, String model) {
    this.uniqueId = uniqueId;
    this.model = model;
  }

  public String getUniqueId() {
    return uniqueId;
  }

  public String getModel() {
    return model;
  }
}
