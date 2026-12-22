// Геозонуудын давхарга: 16% дүүргэлт, хүрээ, нэр (дизайн P6). Машин, трекийн давхаргын доор зурагдана.
import type { GeoJSONSource, Map as MlMap, MapLayerMouseEvent } from 'maplibre-gl';
import { DEFAULT_COLOR, type Geofence } from './geofence-api';
import { boundsOf, drawable, type LngLat } from './geometry';

const SRC = 'geofences';
const LABELS = 'geofence-labels';
const FILL = 'geofences-fill';
const LINE = 'geofences-line';
const TEXT = 'geofences-text';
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

export function attachGeofenceLayer(map: MlMap, onClick?: (id: string) => void): GeofenceLayer {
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
  if (onClick) {
    map.on('click', FILL, click);
    map.on('mouseenter', FILL, enter);
    map.on('mouseleave', FILL, leave);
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
              ? [{ type: 'Feature', properties: { name: g.name }, geometry: { type: 'Point', coordinates: at } }]
              : [];
          }),
        ),
      );
    },
    setSelected: (id) => {
      const on = ['==', ['get', 'id'], id ?? NONE] as ['==', ['get', string], string];
      map.setPaintProperty(FILL, 'fill-opacity', ['case', on, 0.3, 0.16]);
      map.setPaintProperty(LINE, 'line-width', ['case', on, 4, 2]);
    },
    detach: () => {
      try {
        if (onClick) {
          map.off('click', FILL, click);
          map.off('mouseenter', FILL, enter);
          map.off('mouseleave', FILL, leave);
          leave();
        }
        for (const id of [TEXT, LINE, FILL]) if (map.getLayer(id)) map.removeLayer(id);
        for (const id of [LABELS, SRC]) if (map.getSource(id)) map.removeSource(id);
      } catch {
        // Газрын зураг аль хэдийн устсан (unmount).
      }
    },
  };
}
