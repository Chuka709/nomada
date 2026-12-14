package mn.nomada.sim.proto;

import java.util.List;
import java.util.Locale;
import mn.nomada.sim.fifotrack.FifotrackProtocol;
import mn.nomada.sim.gps103.Gps103Protocol;
import mn.nomada.sim.gt06.Gt06Protocol;
import mn.nomada.sim.h02.H02Protocol;
import mn.nomada.sim.meitrack.MeitrackProtocol;
import mn.nomada.sim.ruptela.RuptelaProtocol;
import mn.nomada.sim.teltonika.TeltonikaCodec;
import mn.nomada.sim.teltonika.TeltonikaProtocol;
import mn.nomada.sim.wialon.WialonProtocol;

/** Нэрээр протокол сонгох. */
public final class Protocols {
  private Protocols() {}

  /**
   * Порт бүрд нэг (хувилбарууд — {@code teltonika-8e}, {@code meitrack-ccc} г.м. — ижил порттой).
   */
  public static final List<String> NAMES =
      List.of("teltonika", "gt06", "wialon", "h02", "gps103", "ruptela", "meitrack", "fifotrack");

  /**
   * {@code teltonika} (Codec 8), {@code teltonika-8e}, {@code gt06}, {@code wialon}, {@code h02},
   * {@code gps103} (TK103B), {@code ruptela}, {@code meitrack} (AAA), {@code meitrack-ccc}, {@code
   * fifotrack} (A01), {@code fifotrack-a03}.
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
      case "meitrack", "meitrack-aaa" -> new MeitrackProtocol(false);
      case "meitrack-ccc" -> new MeitrackProtocol(true);
      case "fifotrack", "fifotrack-a01" -> new FifotrackProtocol(false);
      case "fifotrack-a03" -> new FifotrackProtocol(true);
      default ->
          throw new IllegalArgumentException(
              "Протокол: teltonika | teltonika-8e | gt06 | wialon | h02 | gps103 | ruptela"
                  + " | meitrack | meitrack-ccc | fifotrack | fifotrack-a03 — '"
                  + name
                  + "'");
    };
  }
}
