// Тайлангийн газрын зураг: машин бүрийн зам (мэдээлэлтэй хэсэг үргэлжилсэн, холбоогүй хэсэг тасархай), удаан зогсолт,
// хүснэгтээс нээсэн цэг.
import type { GeoJSONSource, Map as MlMap } from 'maplibre-gl';
import { token } from '@/track/track-layer';
import type { ReportMapUnit } from './reports-api';

const LINES = 'report-lines';
const GAPS = 'report-gaps';
const STOPS = 'report-stops';
const FOCUS = 'report-focus';
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

export interface Shown {
  unit: ReportMapUnit;
  color: string;
}
export interface StopHit {
  name: string;
  from: number;
  to: number;
  at: [number, number];
}

export function attachReportLayer(map: MlMap, onStop: (s: StopHit) => void) {
  const surface = token('--surface', '#ffffff');
  const ink = token('--ink', '#1a1f1c');
  for (const id of [LINES, GAPS, STOPS, FOCUS]) map.addSource(id, { type: 'geojson', data: EMPTY });
  const layout = { 'line-join': 'round', 'line-cap': 'round' } as const;
  map.addLayer({
    id: `${LINES}-casing`,
    type: 'line',
    source: LINES,
    layout,
    paint: { 'line-color': surface, 'line-width': 5 },
  });
  map.addLayer({
    id: GAPS,
    type: 'line',
    source: GAPS,
    paint: { 'line-color': ['get', 'color'], 'line-width': 2, 'line-dasharray': [2, 2], 'line-opacity': 0.75 },
  });
  map.addLayer({
    id: LINES,
    type: 'line',
    source: LINES,
    layout,
    paint: { 'line-color': ['get', 'color'], 'line-width': 2.5 },
  });
  map.addLayer({
    id: STOPS,
    type: 'circle',
    source: STOPS,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 3.5, 12, 7],
      'circle-color': surface,
      'circle-stroke-color': ['get', 'color'],
      'circle-stroke-width': 2.5,
    },
  });
  map.addLayer({
    id: FOCUS,
    type: 'circle',
    source: FOCUS,
    paint: {
      'circle-radius': 9,
      'circle-color': token('--danger', '#b42318'),
      'circle-stroke-color': surface,
      'circle-stroke-width': 3,
    },
  });
  map.addLayer({
    id: `${FOCUS}-name`,
    type: 'symbol',
    source: FOCUS,
    layout: {
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Bold'],
      'text-size': 12,
      'text-anchor': 'bottom',
      'text-offset': [0, -1.1],
    },
    paint: { 'text-color': ink, 'text-halo-color': surface, 'text-halo-width': 2 },
  });
  map.on('click', STOPS, (e) => {
    const f = e.features?.[0];
    if (f?.geometry.type !== 'Point') return;
    const { name, from, to } = f.properties as { name: string; from: number; to: number };
    onStop({ name, from, to, at: f.geometry.coordinates as [number, number] });
  });
  map.on('mouseenter', STOPS, () => {
    map.getCanvas().style.cursor = 'pointer';
  });
  map.on('mouseleave', STOPS, () => {
    map.getCanvas().style.cursor = '';
  });

  const set = (id: string, features: GeoJSON.Feature[]): void => {
    void map.getSource<GeoJSONSource>(id)?.setData({ type: 'FeatureCollection', features });
  };
  const multi = ({ unit, color }: Shown, key: 'lines' | 'gaps'): GeoJSON.Feature => ({
    type: 'Feature',
    properties: { color },
    geometry: { type: 'MultiLineString', coordinates: unit[key] },
  });
  return {
    show: (list: readonly Shown[]): void => {
      set(
        LINES,
        list.map((x) => multi(x, 'lines')),
      );
      set(
        GAPS,
        list.map((x) => multi(x, 'gaps')),
      );
      set(
        STOPS,
        list.flatMap(({ unit, color }) =>
          unit.stops.map(([lon, lat, from, to]) => ({
            type: 'Feature' as const,
            properties: { color, name: unit.name, from, to },
            geometry: { type: 'Point' as const, coordinates: [lon, lat] },
          })),
        ),
      );
    },
    focus: (p: { at: [number, number]; name: string } | null): void => {
      set(
        FOCUS,
        p ? [{ type: 'Feature', properties: { name: p.name }, geometry: { type: 'Point', coordinates: p.at } }] : [],
      );
    },
  };
}

/** Бүх зам, зогсолтыг багтаах хүрээ; юу ч байхгүй бол null. */
export function boundsOf(units: readonly ReportMapUnit[]): [[number, number], [number, number]] | null {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (lon: number, lat: number): void => {
    w = Math.min(w, lon);
    e = Math.max(e, lon);
    s = Math.min(s, lat);
    n = Math.max(n, lat);
  };
  for (const u of units) {
    for (const l of [...u.lines, ...u.gaps]) for (const [lon, lat] of l) add(lon, lat);
    for (const [lon, lat] of u.stops) add(lon, lat);
  }
  return w <= e
    ? [
        [w, s],
        [e, n],
      ]
    : null;
}
