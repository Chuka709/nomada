package mn.nomada.sim.track;

import java.util.List;

/** Цэгүүдээр тодорхойлсон зам. Машин замын дагуу нааш цааш (ping-pong) явна. */
public final class Route {
  private static final double EARTH_RADIUS_M = 6_371_000;

  private final String name;
  private final double[] lat;
  private final double[] lon;
  private final double[] cumulative;

  /** {@code points}: [өргөрөг, уртраг] хосууд, градусаар. */
  public Route(String name, List<double[]> points) {
    if (points.size() < 2) {
      throw new IllegalArgumentException("Зам дор хаяж 2 цэгтэй: " + name);
    }
    this.name = name;
    int n = points.size();
    lat = new double[n];
    lon = new double[n];
    cumulative = new double[n];
    for (int i = 0; i < n; i++) {
      lat[i] = points.get(i)[0];
      lon[i] = points.get(i)[1];
      if (i > 0) {
        cumulative[i] = cumulative[i - 1] + distance(lat[i - 1], lon[i - 1], lat[i], lon[i]);
      }
    }
  }

  public String name() {
    return name;
  }

  public double lengthMeters() {
    return cumulative[cumulative.length - 1];
  }

  /** Эхлэлээс {@code meters} явсан байрлал; замын төгсгөлд хүрээд буцна. */
  public Position at(double meters) {
    double length = lengthMeters();
    double d = meters % (2 * length);
    if (d < 0) {
      d += 2 * length;
    }
    boolean back = d > length;
    if (back) {
      d = 2 * length - d;
    }
    int i = 1;
    while (i < cumulative.length - 1 && cumulative[i] < d) {
      i++;
    }
    double segment = cumulative[i] - cumulative[i - 1];
    double t = segment == 0 ? 0 : (d - cumulative[i - 1]) / segment;
    double pLat = lat[i - 1] + (lat[i] - lat[i - 1]) * t;
    double pLon = lon[i - 1] + (lon[i] - lon[i - 1]) * t;
    double heading =
        back
            ? bearing(lat[i], lon[i], lat[i - 1], lon[i - 1])
            : bearing(lat[i - 1], lon[i - 1], lat[i], lon[i]);
    return new Position(pLat, pLon, (int) Math.round(heading) % 360);
  }

  static double distance(double lat1, double lon1, double lat2, double lon2) {
    double p1 = Math.toRadians(lat1);
    double p2 = Math.toRadians(lat2);
    double dp = p2 - p1;
    double dl = Math.toRadians(lon2 - lon1);
    double a =
        Math.sin(dp / 2) * Math.sin(dp / 2)
            + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a));
  }

  static double bearing(double lat1, double lon1, double lat2, double lon2) {
    double p1 = Math.toRadians(lat1);
    double p2 = Math.toRadians(lat2);
    double dl = Math.toRadians(lon2 - lon1);
    double y = Math.sin(dl) * Math.cos(p2);
    double x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (Math.toDegrees(Math.atan2(y, x)) + 360) % 360;
  }

  /** Байрлал ба чиглэл (0–359°, хойд = 0). */
  public record Position(double lat, double lon, int heading) {}
}
