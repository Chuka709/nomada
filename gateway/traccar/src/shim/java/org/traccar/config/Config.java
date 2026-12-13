package org.traccar.config;

import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Nomada shim: Traccar-ийн XML файлтай {@code Config}-ийн оронд санах ойн map. Gateway тохиргоог
 * өөрөө уншаад шаардлагатай Traccar түлхүүрийг {@link #setString}-ээр тавина; бусад нь анхдагч.
 */
public class Config {

  private final Map<String, String> properties = new ConcurrentHashMap<>();

  public boolean hasKey(ConfigKey<?> key) {
    return properties.containsKey(key.getKey());
  }

  public String getString(ConfigKey<String> key) {
    String value = getString(key.getKey());
    return value != null ? value : key.getDefaultValue();
  }

  public String getString(ConfigKey<String> key, String defaultValue) {
    String value = getString(key.getKey());
    return value != null ? value : defaultValue;
  }

  public String getString(String key) {
    return properties.get(key);
  }

  public boolean getBoolean(ConfigKey<Boolean> key) {
    String value = getString(key.getKey());
    return value != null
        ? Boolean.parseBoolean(value)
        : Objects.requireNonNullElse(key.getDefaultValue(), false);
  }

  public int getInteger(ConfigKey<Integer> key) {
    String value = getString(key.getKey());
    return value != null
        ? Integer.parseInt(value)
        : Objects.requireNonNullElse(key.getDefaultValue(), 0);
  }

  public int getInteger(ConfigKey<Integer> key, int defaultValue) {
    String value = getString(key.getKey());
    return value != null ? Integer.parseInt(value) : defaultValue;
  }

  public long getLong(ConfigKey<Long> key) {
    String value = getString(key.getKey());
    return value != null
        ? Long.parseLong(value)
        : Objects.requireNonNullElse(key.getDefaultValue(), 0L);
  }

  public double getDouble(ConfigKey<Double> key) {
    String value = getString(key.getKey());
    return value != null
        ? Double.parseDouble(value)
        : Objects.requireNonNullElse(key.getDefaultValue(), 0.0);
  }

  public void setString(ConfigKey<?> key, String value) {
    properties.put(key.getKey(), value);
  }
}
