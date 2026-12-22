package mn.nomada.stream.alerts;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.List;

/**
 * Геозоны хэлбэр ба цэгээс түүн хүртэлх зай. {@code api/src/alerts/zones.ts}-ийн хуулбар: цэгийг
 * төвд авсан хавтгай проекц, хоёуланг {@code schemas/alert-rules/cases.json}-оор шалгана.
 */
final class Zone {

  private static final double M_PER_DEG = Math.toRadians(1) * 6_371_000;

  private final boolean polygon;

  /** Цагираг, шугам бүр: lon, lat, lon, lat … */
  private final List<double[]> lines;

  /** Тойргийн радиус эсвэл замын хагас өргөн. */
  private final double reachM;

  private double west = Double.POSITIVE_INFINITY;
  private double south = Double.POSITIVE_INFINITY;
  private double east = Double.NEGATIVE_INFINITY;
  private double north = Double.NEGATIVE_INFINITY;

  private Zone(boolean polygon, List<double[]> lines, double reachM) {
    this.polygon = polygon;
    this.lines = lines;
    this.reachM = reachM;
    for (double[] line : lines) {
      for (int i = 0; i < line.length; i += 2) {
        west = Math.min(west, line[i]);
        east = Math.max(east, line[i]);
        south = Math.min(south, line[i + 1]);
        north = Math.max(north, line[i + 1]);
      }
    }
  }

  /** {@code {kind, geometry (GeoJSON), radius_m, width_m}}; танихгүй хэлбэрт алдаа шиднэ. */
  static Zone parse(JsonNode shape) {
    String kind = shape.path("kind").asText();
    JsonNode c = shape.path("geometry").path("coordinates");
    String type = shape.path("geometry").path("type").asText();
    List<double[]> lines = new ArrayList<>();
    switch (type) {
      case "Point" -> lines.add(new double[] {c.path(0).asDouble(), c.path(1).asDouble()});
      case "LineString" -> lines.add(line(c));
      case "Polygon" -> c.forEach(ring -> lines.add(line(ring)));
      case "MultiPolygon" -> c.forEach(p -> p.forEach(ring -> lines.add(line(ring))));
      default -> throw new IllegalArgumentException("геозоны хэлбэр: " + type);
    }
    if (c.isEmpty()) {
      throw new IllegalArgumentException("геозон хоосон");
    }
    double reach =
        switch (kind) {
          case "circle" -> shape.path("radius_m").asDouble();
          case "corridor" -> shape.path("width_m").asDouble() / 2;
          case "polygon" -> 0;
          default -> throw new IllegalArgumentException("геозоны төрөл: " + kind);
        };
    return new Zone(kind.equals("polygon"), List.copyOf(lines), reach);
  }

  private static double[] line(JsonNode points) {
    double[] out = new double[points.size() * 2];
    for (int i = 0; i < points.size(); i++) {
      out[2 * i] = points.get(i).path(0).asDouble();
      out[2 * i + 1] = points.get(i).path(1).asDouble();
    }
    return out;
  }

  /** Цэгийн нүд ({@code cell}° талтай) геозоноос {@code within} м дотор байж болох эсэх. */
  boolean near(double cellWest, double cellSouth, double cell, double within) {
    double top = Math.min(89, Math.max(Math.abs(cellSouth), Math.abs(cellSouth + cell)));
    double kx = Math.cos(Math.toRadians(top)) * M_PER_DEG;
    double pad = pad(within);
    return cellSouth + cell >= south - pad / M_PER_DEG
        && cellSouth <= north + pad / M_PER_DEG
        && cellWest + cell >= west - pad / kx
        && cellWest <= east + pad / kx;
  }

  /** Уртрагийн градус хойшоо богиносдог тул хайрцгийг бага зэрэг илүү тэлнэ. */
  private double pad(double within) {
    return (reachM + within) * 1.05;
  }

  /** Зай (м), дотор бол 0. {@code within}-ээс хол нь тодорхой бол нарийн тооцохгүй, хязгааргүй. */
  double distanceM(double lat, double lon, double within) {
    double kx = Math.cos(Math.toRadians(lat)) * M_PER_DEG;
    double pad = pad(within);
    if (lat < south - pad / M_PER_DEG
        || lat > north + pad / M_PER_DEG
        || lon < west - pad / kx
        || lon > east + pad / kx) {
      return Double.POSITIVE_INFINITY;
    }
    double best = Double.POSITIVE_INFINITY;
    boolean inside = false;
    for (double[] line : lines) {
      double ax = (line[0] - lon) * kx;
      double ay = (line[1] - lat) * M_PER_DEG;
      if (line.length == 2) {
        best = Math.min(best, Math.hypot(ax, ay));
      }
      for (int i = 2; i < line.length; i += 2) {
        double bx = (line[i] - lon) * kx;
        double by = (line[i + 1] - lat) * M_PER_DEG;
        double dx = bx - ax;
        double dy = by - ay;
        double len2 = dx * dx + dy * dy;
        double k = len2 == 0 ? 0 : Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2));
        best = Math.min(best, Math.hypot(ax + k * dx, ay + k * dy));
        if (polygon && (ay > 0) != (by > 0) && ax - (ay * dx) / dy > 0) {
          inside = !inside;
        }
        ax = bx;
        ay = by;
      }
    }
    return inside ? 0 : Math.max(0, best - reachM);
  }

  /** Хоёр цэгийн хоорондох зай (м), ойрын зайд. */
  static double between(double lat1, double lon1, double lat2, double lon2) {
    double x = (lon2 - lon1) * Math.cos(Math.toRadians((lat1 + lat2) / 2));
    return Math.hypot(x, lat2 - lat1) * M_PER_DEG;
  }
}
