package mn.nomada.sim.proto;

import java.util.List;
import java.util.Locale;
import mn.nomada.sim.gps103.Gps103Protocol;
import mn.nomada.sim.gt06.Gt06Protocol;
import mn.nomada.sim.h02.H02Protocol;
import mn.nomada.sim.ruptela.RuptelaProtocol;
import mn.nomada.sim.teltonika.TeltonikaCodec;
import mn.nomada.sim.teltonika.TeltonikaProtocol;
import mn.nomada.sim.wialon.WialonProtocol;

/** Нэрээр протокол сонгох. */
public final class Protocols {
  private Protocols() {}

  public static final List<String> NAMES =
      List.of("teltonika", "gt06", "wialon", "h02", "gps103", "ruptela");

  /**
   * {@code teltonika} (Codec 8), {@code teltonika-8e}, {@code gt06}, {@code wialon}, {@code h02},
   * {@code gps103} (TK103B), {@code ruptela}.
   */
  public static Protocol byName(String name) {
    return switch (name.toLowerCase(Locale.ROOT)) {
      case "teltonika", "teltonika-8" -> new TeltonikaProtocol(TeltonikaCodec.CODEC_8);
      case "teltonika-8e" -> new TeltonikaProtocol(TeltonikaCodec.CODEC_8E);
      case "gt06" -> new Gt06Protocol();
      case "wialon" -> new WialonProtocol();
      case "h02" -> new H02Protocol();
      case "gps103", "tk103", "tk103b" -> new Gps103Protocol();
      case "ruptela" -> new RuptelaProtocol();
      default ->
          throw new IllegalArgumentException(
              "Протокол: teltonika | teltonika-8e | gt06 | wialon | h02 | gps103 | ruptela — '"
                  + name
                  + "'");
    };
  }
}
