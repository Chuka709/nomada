// Төлөвлөх газрын зураг: сонгосон маршрут тод, бусад нь бүдэг (нэр нь шугам дээрээ); оноогоогүй захиалга хоосон цагираг.
import type { ExpressionSpecification, GeoJSONSource, Map as MlMap, MapMouseEvent } from 'maplibre-gl';
import { token } from '@/track/track-layer';
import type { Point } from './routes-api';

const LINES = 'rt-lines';
const STOPS = 'rt-stops';
const FREE = 'rt-free';
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

export interface MapRoute {
  id: string;
  name: string;
  active: boolean;
  path: [number, number][] | null;
  start: Point | null;
  stops: { location: Point; late: boolean; done: boolean }[];
}
export interface RoutesLayer {
  setRoutes: (routes: readonly MapRoute[]) => void;
  setFree: (orders: readonly { id: string; location: Point; picked: boolean }[]) => void;
  fit: (points: readonly Point[]) => void;
  remove: () => void;
}
const point = (p: Point, properties: Record<string, unknown>): GeoJSON.Feature => ({
  type: 'Feature',
  properties,
  geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
});

export function attachRoutesLayer(
  map: MlMap,
  on: { route: (id: string) => void; free: (id: string) => void },
): RoutesLayer {
  const surface = token('--surface', '#ffffff');
  const ink = token('--ink', '#1a1f1c');
  const brand = token('--brand', '#0b6b61');
  const muted = token('--ink-muted', '#59615b');
  const active: ExpressionSpecification = ['get', 'active'];
  const byActive = <T>(yes: T, no: T): ExpressionSpecification => ['case', active, yes, no] as ExpressionSpecification;
  for (const id of [LINES, STOPS, FREE]) map.addSource(id, { type: 'geojson', data: EMPTY });
  const line = { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': byActive(1, 0) } as const;
  map.addLayer({
    id: `${LINES}-casing`,
    type: 'line',
    source: LINES,
    layout: line,
    paint: { 'line-color': surface, 'line-width': byActive(8, 5), 'line-opacity': byActive(1, 0.7) },
  });
  map.addLayer({
    id: LINES,
    type: 'line',
    source: LINES,
    layout: line,
    paint: { 'line-color': byActive(brand, muted), 'line-width': byActive(4, 2.5), 'line-opacity': byActive(1, 0.75) },
  });
  map.addLayer({
    id: `${LINES}-name`,
    type: 'symbol',
    source: LINES,
    filter: ['!', active],
    layout: {
      'symbol-placement': 'line',
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Bold'],
      'text-size': 12,
    },
    paint: { 'text-color': ink, 'text-halo-color': surface, 'text-halo-width': 2 },
  });
  map.addLayer({
    id: FREE,
    type: 'circle',
    source: FREE,
    paint: {
      'circle-radius': 7,
      'circle-color': ['case', ['get', 'picked'], ink, surface],
      'circle-stroke-color': ink,
      'circle-stroke-width': 2.5,
    },
  });
  map.addLayer({
    id: STOPS,
    type: 'circle',
    source: STOPS,
    layout: { 'circle-sort-key': byActive(1, 0) },
    paint: {
      'circle-radius': byActive(11, 4),
      'circle-color': [
        'case',
        ['!', active],
        muted,
        ['get', 'start'],
        ink,
        ['get', 'done'],
        muted,
        ['get', 'late'],
        token('--danger', '#b42318'),
        brand,
      ],
      'circle-stroke-color': surface,
      'circle-stroke-width': 2,
    },
  });
  map.addLayer({
    id: `${STOPS}-n`,
    type: 'symbol',
    source: STOPS,
    filter: active,
    layout: {
      'text-field': ['get', 'n'],
      'text-font': ['Noto Sans Bold'],
      'text-size': 12,
      'text-overlap': 'always',
      'text-ignore-placement': true,
    },
    // Дүүргэлт нь горим бүрд `surface`-ийн эсрэг тод/бүдэг тул тоо үргэлж уншигдана.
    paint: { 'text-color': surface },
  });

  const idAt = (e: MapMouseEvent, layers: string[]): string | null => {
    const id: unknown = map.queryRenderedFeatures(e.point, { layers })[0]?.properties['id'];
    return typeof id === 'string' ? id : null;
  };
  const click = (e: MapMouseEvent): void => {
    const free = idAt(e, [FREE]);
    if (free) {
      on.free(free);
      return;
    }
    const route = idAt(e, [STOPS, `${LINES}-casing`]);
    if (route) on.route(route);
  };
  const move = (e: MapMouseEvent): void => {
    map.getCanvas().style.cursor = idAt(e, [FREE, STOPS, `${LINES}-casing`]) ? 'pointer' : '';
  };
  map.on('click', click);
  map.on('mousemove', move);
  const set = (id: string, features: GeoJSON.Feature[]): void => {
    void map.getSource<GeoJSONSource>(id)?.setData({ type: 'FeatureCollection', features });
  };
  return {
    setRoutes: (routes) => {
      set(
        LINES,
        routes.flatMap((r) =>
          r.path
            ? [
                {
                  type: 'Feature' as const,
                  properties: { id: r.id, name: r.name, active: r.active },
                  geometry: { type: 'LineString' as const, coordinates: r.path },
                },
              ]
            : [],
        ),
      );
      set(
        STOPS,
        routes.flatMap((r) => [
          ...(r.start
            ? [point(r.start, { id: r.id, active: r.active, start: true, late: false, done: false, n: '' })]
            : []),
          ...r.stops.map((s, i) =>
            point(s.location, {
              id: r.id,
              active: r.active,
              start: false,
              late: s.late,
              done: s.done,
              n: String(i + 1),
            }),
          ),
        ]),
      );
    },
    setFree: (orders) => {
      set(
        FREE,
        orders.map((o) => point(o.location, { id: o.id, picked: o.picked })),
      );
    },
    fit: (points) => {
      const [lats, lons] = [points.map((p) => p.lat), points.map((p) => p.lon)];
      if (points.length === 0) return;
      map.fitBounds(
        [
          [Math.min(...lons), Math.min(...lats)],
          [Math.max(...lons), Math.max(...lats)],
        ],
        { padding: Math.min(60, map.getContainer().clientHeight * 0.15), maxZoom: 14, duration: 600 },
      );
    },
    remove: () => {
      try {
        map.off('click', click);
        map.off('mousemove', move);
        for (const id of [`${STOPS}-n`, STOPS, FREE, `${LINES}-name`, LINES, `${LINES}-casing`]) {
          if (map.getLayer(id)) map.removeLayer(id);
        }
        for (const id of [LINES, STOPS, FREE]) if (map.getSource(id)) map.removeSource(id);
      } catch {
        // Газрын зураг аль хэдийн устсан (unmount) — арилгах зүйлгүй.
      }
    },
  };
}
