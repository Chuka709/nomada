package mn.nomada.stream.alerts;

import java.util.Locale;
import java.util.Map;
import java.util.Set;
import mn.nomada.schemas.telemetry.v1.ParamValue;
import org.jspecify.annotations.Nullable;

/**
 * Бичлэгийн дохио: SOS, тэжээл. Нэрс нь {@code api/src/alerts/evaluate.ts}, {@code
 * rule-preview.ts}-тэй ижил.
 *
 * @param power гадаад тэжээл, В; мэдээлэлгүй бол null
 */
record Signals(@Nullable Double power, boolean sos, boolean cut, boolean restored) {

  static final Signals NONE = new Signals(null, false, false, false);

  /** Traccar-ийн нэр ба GPS103-ийн түүхий команд (Wialon-оос дамжихад {@code command}). */
  private static final Set<String> SOS = Set.of("sos", "help me");

  private static final Set<String> CUT = Set.of("powercut", "removing", "ac alarm");
  private static final String RESTORED = "powerrestored";

  static Signals of(Map<String, ParamValue> params) {
    Double power = number(params.get("power"));
    return parse(
        power == null ? number(params.get("pwr_ext")) : power,
        text(params.get("alarm")) + "," + text(params.get("command")));
  }

  static Signals parse(@Nullable Double power, String alarms) {
    boolean sos = false;
    boolean cut = false;
    boolean restored = false;
    for (String raw : alarms.split(",", -1)) {
      String a = raw.trim().toLowerCase(Locale.ROOT);
      sos |= SOS.contains(a);
      cut |= CUT.contains(a);
      restored |= RESTORED.equals(a);
    }
    return new Signals(power, sos, cut, restored);
  }

  private static String text(@Nullable ParamValue v) {
    return v == null ? "" : v.getStringValue();
  }

  private static @Nullable Double number(@Nullable ParamValue v) {
    if (v == null) {
      return null;
    }
    return switch (v.getKindCase()) {
      case DOUBLE_VALUE -> v.getDoubleValue();
      case INT64_VALUE -> (double) v.getInt64Value();
      default -> null;
    };
  }
}
