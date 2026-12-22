// Геозонуудын давхарга: 16% дүүргэлт, хүрээ, нэр (дизайн P6). Машин, трекийн давхаргын доор зурагдана.
import type { GeoJSONSource, Map as MlMap, MapLayerMouseEvent } from 'maplibre-gl';
import { DEFAULT_COLOR, type Geofence } from './geofence-api';
import { boundsOf, drawable, type LngLat } from './geometry';

const NONE = '';

export const token = (name: string, fallback: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

// Засах, хадгалах бүрт өөрчлөгдөөгүй мянга мянган геозоны хүрээг дахин тооцохгүй.
const shapes = new WeakMap<Geofence, ReturnType<typeof drawable>>();
const shapeOf = (g: Geofence): ReturnType<typeof drawable> => {
  const known = shapes.get(g);
  if (known) return known;
  const s = drawable(g);
  shapes.set(g, s);
  return s;
};

const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features });

/** Нэрийн байрлал: төв (замд — дунд цэг). */
function labelAt(g: Geofence): LngLat | null {
  const geo = g.geometry;
  if (geo.type === 'Point') return geo.coordinates;
  if (geo.type === 'LineString') return geo.coordinates[Math.floor(geo.coordinates.length / 2)] ?? null;
  const b = boundsOf((geo.type === 'Polygon' ? geo.coordinates[0] : geo.coordinates[0]?.[0]) ?? []);
  return b && [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2];
}

export interface GeofenceLayer {
  setData: (list: readonly Geofence[]) => void;
  setSelected: (id: string | null) => void;
  detach: () => void;
}

export interface LayerOptions {
  /** Нэг газрын зурагт хэд хэдэн төрөл (геозон, цэг) зэрэг харуулахад source/давхаргын нэр давхцахгүй. */
  prefix?: 'geofences' | 'places' | 'import';
  /** Холоос харахад ч алга болохгүй төвийн цэг (жижиг радиустай цэгүүдэд). */
  dots?: boolean;
  onClick?: ((id: string) => void) | undefined;
}

export function attachGeofenceLayer(
  map: MlMap,
  { prefix = 'geofences', dots = false, onClick }: LayerOptions = {},
): GeofenceLayer {
  const SRC = prefix;
  const LABELS = `${prefix}-labels`;
  const FILL = `${prefix}-fill`;
  const LINE = `${prefix}-line`;
  const DOT = `${prefix}-dot`;
  const TEXT = `${prefix}-text`;
  const above = map
    .getStyle()
    .layers.find((l) => 'source' in l && typeof l.source === 'string' && /^(units|track)/.test(l.source))?.id;
  map.addSource(SRC, { type: 'geojson', data: fc([]) });
  map.addSource(LABELS, { type: 'geojson', data: fc([]) });
  map.addLayer(
    {
      id: FILL,
      type: 'fill',
      source: SRC,
      paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.16 },
    },
    above,
  );
  map.addLayer(
    {
      id: LINE,
      type: 'line',
      source: SRC,
      layout: { 'line-join': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-width': 2 },
    },
    above,
  );
  if (dots) {
    map.addLayer(
      {
        id: DOT,
        type: 'circle',
        source: LABELS,
        paint: {
          'circle-radius': 5,
          'circle-color': ['get', 'color'],
          'circle-stroke-color': token('--surface', '#ffffff'),
          'circle-stroke-width': 2,
        },
      },
      above,
    );
  }
  map.addLayer(
    {
      id: TEXT,
      type: 'symbol',
      source: LABELS,
      minzoom: 9,
      layout: {
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Bold'],
        'text-size': 12,
        'text-max-width': 10,
        ...(dots ? { 'text-anchor': 'top', 'text-offset': [0, 0.8] } : {}),
      },
      paint: {
        'text-color': token('--ink', '#18201b'),
        'text-halo-color': token('--surface', '#ffffff'),
        'text-halo-width': 1.5,
      },
    },
    above,
  );
  const click = (e: MapLayerMouseEvent): void => {
    const id: unknown = e.features?.[0]?.properties.id;
    if (typeof id === 'string') onClick?.(id);
  };
  const enter = (): void => {
    map.getCanvas().style.cursor = 'pointer';
  };
  const leave = (): void => {
    map.getCanvas().style.cursor = '';
  };
  const targets = dots ? [FILL, DOT] : [FILL];
  if (onClick) {
    // Нэг дор олон давхаргад даралт нэг л удаа.
    map.on('click', targets, click);
    map.on('mouseenter', targets, enter);
    map.on('mouseleave', targets, leave);
  }
  return {
    setData: (list) => {
      void map.getSource<GeoJSONSource>(SRC)?.setData(
        fc(
          list.map((g) => ({
            type: 'Feature',
            properties: { id: g.id, color: g.color ?? DEFAULT_COLOR },
            geometry: shapeOf(g),
          })),
        ),
      );
      void map.getSource<GeoJSONSource>(LABELS)?.setData(
        fc(
          list.flatMap((g) => {
            const at = labelAt(g);
            return at
              ? [
                  {
                    type: 'Feature',
                    properties: { id: g.id, name: g.name, color: g.color ?? DEFAULT_COLOR },
                    geometry: { type: 'Point', coordinates: at },
                  },
                ]
              : [];
          }),
        ),
      );
    },
    setSelected: (id) => {
      const on = ['==', ['get', 'id'], id ?? NONE] as ['==', ['get', string], string];
      map.setPaintProperty(FILL, 'fill-opacity', ['case', on, 0.3, 0.16]);
      map.setPaintProperty(LINE, 'line-width', ['case', on, 4, 2]);
      if (dots) map.setPaintProperty(DOT, 'circle-radius', ['case', on, 8, 5]);
    },
    detach: () => {
      try {
        if (onClick) {
          map.off('click', targets, click);
          map.off('mouseenter', targets, enter);
          map.off('mouseleave', targets, leave);
          leave();
        }
        for (const id of [TEXT, DOT, LINE, FILL]) if (map.getLayer(id)) map.removeLayer(id);
        for (const id of [LABELS, SRC]) if (map.getSource(id)) map.removeSource(id);
      } catch {
        // Газрын зураг аль хэдийн устсан (unmount).
      }
    },
  };
}
