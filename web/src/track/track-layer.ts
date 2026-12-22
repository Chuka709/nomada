// Газрын зураг дээрх трек: хурдаар өнгөт шугам, эхлэл/төгсгөлийн цэг, тоглуулагчийн байрлал. Машины давхаргын
// доор (машинууд трекийн дээр харагдана). Өнгө — дизайн системийн token (гэрэл/харанхуй горим).
import type { ExpressionSpecification, GeoJSONSource, Map as MlMap } from 'maplibre-gl';
import { fitTracks } from './fit';
import { speedSegments, type Stop, type Track } from './track-api';

const LINE = 'track-line';
const LINE_RAW = 'track-line-raw';
const ENDS = 'track-ends';
const HEAD = 'track-head';
const STOPS = 'track-stops';
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

export const token = (name: string, fallback: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/** Машины давхаргын хамгийн доод давхарга — трек түүний доор. */
export function firstUnitLayer(map: MlMap): string | undefined {
  return map
    .getStyle()
    .layers.find((l) => 'source' in l && typeof l.source === 'string' && l.source.startsWith('units'))?.id;
}

export interface TrackLayer {
  /** Зураасыг солино (GPS ↔ зам дээр тааруулсан); `offRoad` хэрчмүүд тасархай. */
  setLine: (tr: Track, offRoad?: Uint8Array) => void;
  setHead: (at: { lat: number; lon: number } | null) => void;
  remove: () => void;
}

export function showTrack(map: MlMap, tr: Track, stops: readonly Stop[]): TrackLayer {
  const before = firstUnitLayer(map);
  const ends: GeoJSON.FeatureCollection =
    tr.length === 0
      ? EMPTY
      : {
          type: 'FeatureCollection',
          features: [0, tr.length - 1].map((i, k) => ({
            type: 'Feature',
            properties: { end: k === 0 ? 'start' : 'finish' },
            geometry: { type: 'Point', coordinates: [tr.lon[i] ?? 0, tr.lat[i] ?? 0] },
          })),
        };
  map.addSource(LINE, { type: 'geojson', data: speedSegments(tr), lineMetrics: false });
  map.addSource(ENDS, { type: 'geojson', data: ends });
  map.addSource(HEAD, { type: 'geojson', data: EMPTY });
  map.addSource(STOPS, {
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: stops.map((s) => ({
        type: 'Feature',
        properties: { minutes: Math.round((s.end - s.start) / 60_000) },
        geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
      })),
    },
  });
  map.addLayer(
    {
      id: `${LINE}-casing`,
      type: 'line',
      source: LINE,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': token('--surface', '#ffffff'), 'line-width': 7, 'line-opacity': 0.9 },
    },
    before,
  );
  const color: ExpressionSpecification = [
    'match',
    ['get', 'band'],
    0,
    token('--status-moving', '#15803d'),
    1,
    token('--warning', '#9a5300'),
    2,
    token('--danger', '#b42318'),
    token('--status-offline', '#6b736d'),
  ];
  map.addLayer(
    {
      id: LINE,
      type: 'line',
      source: LINE,
      filter: ['!', ['has', 'raw']],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-width': 4, 'line-color': color },
    },
    before,
  );
  map.addLayer(
    {
      id: LINE_RAW,
      type: 'line',
      source: LINE,
      filter: ['has', 'raw'],
      layout: { 'line-join': 'round' },
      paint: { 'line-width': 4, 'line-color': color, 'line-dasharray': [2, 1.25] },
    },
    before,
  );
  map.addLayer(
    {
      id: ENDS,
      type: 'circle',
      source: ENDS,
      paint: {
        'circle-radius': 6,
        'circle-color': [
          'match',
          ['get', 'end'],
          'start',
          token('--status-moving', '#15803d'),
          token('--ink', '#1a1f1c'),
        ],
        'circle-stroke-color': token('--surface', '#ffffff'),
        'circle-stroke-width': 2,
      },
    },
    before,
  );
  // Зогсолт: удаан байх тусам том (5 мин → 5 px, 2 цаг+ → 10 px).
  map.addLayer(
    {
      id: STOPS,
      type: 'circle',
      source: STOPS,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['get', 'minutes'], 5, 5, 120, 10],
        'circle-color': token('--status-stopped', '#2257c9'),
        'circle-stroke-color': token('--surface', '#ffffff'),
        'circle-stroke-width': 2,
      },
    },
    before,
  );
  map.addLayer({
    id: HEAD,
    type: 'circle',
    source: HEAD,
    paint: {
      'circle-radius': 8,
      'circle-color': token('--brand', '#0b6b61'),
      'circle-stroke-color': token('--surface', '#ffffff'),
      'circle-stroke-width': 3,
    },
  });

  // Баруун талд машины самбар нээлттэй.
  fitTracks(map, [tr], 420);

  return {
    setLine: (line, offRoad) => {
      void map.getSource<GeoJSONSource>(LINE)?.setData(speedSegments(line, offRoad));
    },
    setHead: (at) => {
      const src = map.getSource<GeoJSONSource>(HEAD);
      void src?.setData(
        at
          ? {
              type: 'FeatureCollection',
              features: [
                { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [at.lon, at.lat] } },
              ],
            }
          : EMPTY,
      );
    },
    remove: () => {
      try {
        for (const id of [HEAD, STOPS, ENDS, LINE_RAW, LINE, `${LINE}-casing`])
          if (map.getLayer(id)) map.removeLayer(id);
        for (const id of [HEAD, STOPS, ENDS, LINE]) if (map.getSource(id)) map.removeSource(id);
      } catch {
        // Газрын зураг аль хэдийн устсан (unmount) — арилгах зүйлгүй.
      }
    },
  };
}
