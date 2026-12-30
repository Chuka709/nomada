package mn.nomada.gateway.protocol;

import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.stream.Collectors;

/** Дэмждэг протоколууд, {@code RawPacket.protocol}-ийн нэрээр. */
public final class Protocols {

  private static final Map<String, ProtocolSpec> BY_NAME =
      List.of(
              new TeltonikaSpec(),
              new Gt06Spec(),
              new WialonSpec(),
              new H02Spec(),
              new Gps103Spec(),
              new RuptelaSpec(),
              new MeitrackSpec(),
              new FifotrackSpec())
          .stream()
          .collect(Collectors.toUnmodifiableMap(ProtocolSpec::getName, Function.identity()));

  private Protocols() {}

  public static Map<String, ProtocolSpec> byName() {
    return BY_NAME;
  }
}
