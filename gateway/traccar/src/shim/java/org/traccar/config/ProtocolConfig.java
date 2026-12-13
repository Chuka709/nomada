package org.traccar.config;

import java.util.List;

/**
 * Nomada shim: {@code Keys.PROTOCOL_PORT}-д хэрэгтэй {@code PortSuffix} л. Портыг gateway өөрөө
 * тохируулдаг тул анхдагч порт байхгүй.
 */
public final class ProtocolConfig {

  private ProtocolConfig() {}

  static class PortSuffix extends ConfigSuffix<Integer> {

    PortSuffix(String key, List<KeyType> types) {
      super(key, types, null);
    }

    @Override
    public ConfigKey<Integer> withPrefix(String protocol) {
      return new IntegerConfigKey(protocol + keySuffix, types);
    }
  }
}
