package org.traccar.helper.model;

import org.traccar.config.ConfigKey;
import org.traccar.config.Keys;
import org.traccar.config.KeyType;
import org.traccar.session.cache.CacheManager;

/**
 * Nomada shim: Traccar төхөөрөмж → бүлэг → сервер → тохиргоо дарааллаар хайдаг. Gateway-д
 * төхөөрөмж/бүлгийн атрибут байхгүй тул зөвхөн тохиргоо, дараа нь анхдагч.
 */
public final class AttributeUtil {

  private AttributeUtil() {}

  @SuppressWarnings("unchecked")
  public static <T> T lookup(CacheManager cacheManager, ConfigKey<T> key, long deviceId) {
    String value =
        key.hasType(KeyType.CONFIG) ? cacheManager.getConfig().getString(key.getKey()) : null;
    if (value == null) {
      return key.getDefaultValue();
    }
    Class<T> valueClass = key.getValueClass();
    if (valueClass.equals(Boolean.class)) {
      return (T) Boolean.valueOf(value);
    } else if (valueClass.equals(Integer.class)) {
      return (T) Integer.valueOf(value);
    } else if (valueClass.equals(Long.class)) {
      return (T) Long.valueOf(value);
    } else if (valueClass.equals(Double.class)) {
      return (T) Double.valueOf(value);
    }
    return (T) value;
  }

  /** Traccar-тай ижил дараалал: төхөөрөмжийн атрибут (gateway-д алга) → протоколын тохиргоо → анхдагч. */
  public static String getDevicePassword(
      CacheManager cacheManager, long deviceId, String protocol, String defaultPassword) {
    String password = lookup(cacheManager, Keys.DEVICE_PASSWORD, deviceId);
    if (password != null) {
      return password;
    }
    if (protocol != null) {
      password =
          cacheManager.getConfig().getString(Keys.PROTOCOL_DEVICE_PASSWORD.withPrefix(protocol));
      if (password != null) {
        return password;
      }
    }
    return defaultPassword;
  }
}
