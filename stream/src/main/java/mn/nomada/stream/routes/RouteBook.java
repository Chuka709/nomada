package mn.nomada.stream.routes;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.google.protobuf.InvalidProtocolBufferException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import mn.nomada.schemas.route.v1.RouteStops;
import mn.nomada.stream.CompactedLoader;
import mn.nomada.stream.Topics;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** Явж буй маршрутуудын цэгийн бүтэн хуулбар ({@code route.stops}, ADR-0021 §4). */
public final class RouteBook {

  private static final Logger LOG = LoggerFactory.getLogger(RouteBook.class);
  private static final ObjectMapper JSON = new ObjectMapper();

  /** Цэг, дарааллаараа. */
  record Stop(UUID id, double lat, double lon, double radiusM) {}

  /**
   * Маршрут.
   *
   * @param fromMs үүнээс өмнөх бичлэг хамаарахгүй
   */
  record Route(UUID id, String tenant, String unit, long fromMs, List<Stop> stops) {}

  /** Нэг бүтэн хуулбар. */
  final class Copy implements CompactedLoader.Copy {
    private final Map<String, Route> routes = new ConcurrentHashMap<>();
    private final Map<String, List<Route>> byUnit = new ConcurrentHashMap<>();

    @Override
    public void apply(String topic, String key, byte @Nullable [] value) {
      String id = key.toLowerCase(Locale.ROOT);
      Route old = routes.remove(id);
      if (old != null) {
        List<Route> rest =
            byUnit.getOrDefault(old.unit(), List.of()).stream()
                .filter(r -> !r.id().equals(old.id()))
                .toList();
        if (rest.isEmpty()) {
          byUnit.remove(old.unit());
        } else {
          byUnit.put(old.unit(), rest);
        }
      }
      if (value == null) {
        return;
      }
      try {
        Route route = parse(RouteStops.parseFrom(value));
        routes.put(id, route);
        List<Route> all = new ArrayList<>(byUnit.getOrDefault(route.unit(), List.of()));
        all.add(route);
        byUnit.put(route.unit(), List.copyOf(all));
      } catch (InvalidProtocolBufferException
          | JsonProcessingException
          | IllegalArgumentException e) {
        LOG.error("{}: {} бичлэг эвдэрсэн — алгаслаа: {}", topic, id, e.toString());
      }
    }

    @Override
    public void compile() {}

    @Override
    public void install() {
      current = this;
    }

    @Override
    public String toString() {
      return routes.size() + " явж буй маршрут ачааллаа";
    }
  }

  private static Route parse(RouteStops r) throws JsonProcessingException {
    JsonNode spec = JSON.readTree(r.getSpecJson());
    List<Stop> stops = new ArrayList<>();
    for (JsonNode s : spec.path("stops")) {
      if (!s.path("lat").isNumber()
          || !s.path("lon").isNumber()
          || !s.path("radius_m").isNumber()) {
        throw new IllegalArgumentException("цэгийн lat, lon, radius_m");
      }
      stops.add(
          new Stop(
              UUID.fromString(s.path("id").asText()),
              s.path("lat").asDouble(),
              s.path("lon").asDouble(),
              s.path("radius_m").asDouble()));
    }
    if (!spec.path("from_ms").isIntegralNumber()) {
      throw new IllegalArgumentException("from_ms");
    }
    return new Route(
        UUID.fromString(r.getRouteId()),
        r.getTenantId().toLowerCase(Locale.ROOT),
        r.getUnitId().toLowerCase(Locale.ROOT),
        spec.path("from_ms").asLong(),
        List.copyOf(stops));
  }

  private volatile @Nullable Copy current;

  CompactedLoader loader(String bootstrap) {
    return new CompactedLoader(bootstrap, "route-book", List.of(Topics.ROUTE_STOPS), Copy::new);
  }

  /** Машины явж буй маршрутууд. */
  List<Route> routesFor(String tenant, String unit) {
    Copy c = current;
    if (c == null) {
      throw new IllegalStateException("маршрут ачаалагдаагүй");
    }
    return c.byUnit.getOrDefault(unit, List.of()).stream()
        .filter(r -> r.tenant().equals(tenant))
        .toList();
  }
}
