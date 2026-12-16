package org.traccar.session.cache;

import org.traccar.config.Config;

/**
 * Nomada shim: Traccar-ийн төхөөрөмж/бүлгийн атрибутын кэшийн оронд. Төхөөрөмжийн тусгай атрибут
 * одоохондоо байхгүй — {@link org.traccar.helper.model.AttributeUtil} тохиргоо эсвэл анхдагчийг
 * буцаана.
 */
public class CacheManager {

  private final Config config;

  public CacheManager(Config config) {
    this.config = config;
  }

  public Config getConfig() {
    return config;
  }

  /**
   * Traccar-ийн кэшээс объект ({@code BaseProtocolEncoder.write}-ийн лог, загвар). Gateway энэ
   * кэшийг барьдаггүй: командыг {@code encodeCommand}-оор шууд кодлоно (ADR-0015).
   */
  public <T> T getObject(Class<T> clazz, long id) {
    throw new UnsupportedOperationException(
        "gateway: Traccar-ийн " + clazz.getSimpleName() + " кэш байхгүй (id " + id + ")");
  }
}
