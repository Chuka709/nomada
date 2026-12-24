package mn.nomada.stream.alerts;

import com.fasterxml.jackson.databind.JsonNode;
import java.math.BigDecimal;
import java.math.MathContext;
import java.math.RoundingMode;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import mn.nomada.schemas.telemetry.v1.ParamValue;
import org.jspecify.annotations.Nullable;

/**
 * Машины нэг мэдрэгч: түүхий параметрээс утга (ADR-0025 §1–2). {@code
 * api/src/sensors/sensor.ts}-тэй ижил дүн: хоёулаа {@code schemas/sensors/cases.json}-ийг давна.
 */
final class Sensor {

  /**
   * Нэг бичлэгийн хэмжилт. Параметр нь ирээгүй бол хэмжилт огт байхгүй (null); {@code value ==
   * null} — ирсэн ч утгагүй: зөв хүрээнээс гадуур эсвэл асаалт унтраалттай.
   */
  record Reading(@Nullable Double value) {
    static final Reading NONE = new Reading(null);
  }

  /** Анхааруулгад харуулах нэр, төрөл, нэгж. */
  record Label(String name, String kind, String unit) {}

  private record Source(String param, double factor) {}

  private record Knot(double x, double y) {}

  /** {@code table} — тохируулгын хүснэгт, x өсөхөөр. */
  private record Period(long from, double min, double max, List<Knot> table) {}

  private final List<Source> sources = new ArrayList<>();
  private final boolean onlyIgnitionOn;
  private final List<Period> periods = new ArrayList<>();

  private Sensor(JsonNode spec) {
    for (JsonNode s : spec.path("sources")) {
      sources.add(new Source(s.path("param").asText(), s.path("factor").asDouble()));
    }
    this.onlyIgnitionOn = spec.path("only_ignition_on").asBoolean();
    for (JsonNode c : spec.path("calibrations")) {
      List<Knot> table = new ArrayList<>();
      for (JsonNode k : c.path("table")) {
        table.add(new Knot(k.path("x").asDouble(), k.path("y").asDouble()));
      }
      periods.add(
          new Period(
              c.path("valid_from").isTextual()
                  ? OffsetDateTime.parse(c.path("valid_from").asText()).toInstant().toEpochMilli()
                  : Long.MIN_VALUE,
              c.path("valid_min").asDouble(Double.NEGATIVE_INFINITY),
              c.path("valid_max").asDouble(Double.POSITIVE_INFINITY),
              List.copyOf(table)));
    }
    if (sources.isEmpty() || periods.isEmpty()) {
      throw new IllegalArgumentException("мэдрэгч: эх параметр, тохируулга хоосон");
    }
  }

  /** Эвдэрсэн тохиргоонд {@link IllegalArgumentException}. */
  static Sensor parse(JsonNode spec) {
    try {
      return new Sensor(spec);
    } catch (java.time.DateTimeException e) {
      throw new IllegalArgumentException(e.getMessage(), e);
    }
  }

  /**
   * @param ignition энэ бичлэгийнх; мэдээлэлгүй эсвэл асаалтын утас холбоогүй бол null
   */
  @Nullable Reading read(Map<String, ParamValue> params, long t, @Nullable Boolean ignition) {
    for (Source s : sources) {
      Double raw = Signals.number(params.get(s.param()));
      double x = raw == null ? Double.NaN : raw * s.factor();
      if (!Double.isFinite(x)) {
        continue;
      }
      if (onlyIgnitionOn && Boolean.FALSE.equals(ignition)) {
        return Reading.NONE;
      }
      Period p = periods.get(0);
      for (Period next : periods) {
        if (next.from() <= t) {
          p = next;
        }
      }
      return x < p.min() || x > p.max() ? Reading.NONE : new Reading(tidy(calibrate(p, x)));
    }
    return null;
  }

  private static double calibrate(Period p, double v) {
    List<Knot> table = p.table();
    if (table.isEmpty()) {
      return v;
    }
    if (v >= table.getLast().x()) {
      return table.getLast().y();
    }
    Knot a = table.getFirst();
    for (Knot b : table) {
      if (b.x() > v) {
        return v <= a.x() ? a.y() : a.y() + ((v - a.x()) * (b.y() - a.y())) / (b.x() - a.x());
      }
      a = b;
    }
    return a.y();
  }

  /** Хөвөгч таслалын сүүл (0.30000000000000004) хязгаартай тэнцүү утгыг «давсан» болгохгүй. */
  private static double tidy(double v) {
    return new BigDecimal(v).round(new MathContext(10, RoundingMode.HALF_UP)).doubleValue();
  }
}
