// Харьцуулж буй машинуудын зам: машин бүр өөрийн өнгөтэй шугам, тоглуулагчийн байрлалд нэртэй цэг.
import type { GeoJSONSource, Map as MlMap } from 'maplibre-gl';
import { firstUnitLayer, token } from './track-layer';
import type { Track } from './track-api';

const LINES = 'compare-lines';
const HEADS = 'compare-heads';
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

export interface CompareLayer {
  setLines: (lines: readonly { color: string; track: Track }[]) => void;
  setHeads: (heads: readonly { color: string; name: string; lat: number; lon: number }[]) => void;
  remove: () => void;
}

export function attachCompareLayer(map: MlMap): CompareLayer {
  const before = firstUnitLayer(map);
  const surface = token('--surface', '#ffffff');
  map.addSource(LINES, { type: 'geojson', data: EMPTY });
  map.addSource(HEADS, { type: 'geojson', data: EMPTY });
  const layout = { 'line-join': 'round', 'line-cap': 'round' } as const;
  map.addLayer(
    { id: `${LINES}-casing`, type: 'line', source: LINES, layout, paint: { 'line-color': surface, 'line-width': 6 } },
    before,
  );
  map.addLayer(
    { id: LINES, type: 'line', source: LINES, layout, paint: { 'line-color': ['get', 'color'], 'line-width': 3 } },
    before,
  );
  map.addLayer({
    id: HEADS,
    type: 'circle',
    source: HEADS,
    paint: {
      'circle-radius': 8,
      'circle-color': ['get', 'color'],
      'circle-stroke-color': surface,
      'circle-stroke-width': 3,
    },
  });
  map.addLayer({
    id: `${HEADS}-name`,
    type: 'symbol',
    source: HEADS,
    layout: {
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Bold'],
      'text-size': 12,
      // Ойрхон машинуудын нэр давхцахгүй талдаа гарна; зай олдохгүй бол ч нуухгүй.
      'text-variable-anchor': ['bottom', 'top', 'left', 'right'],
      'text-radial-offset': 1,
      'text-overlap': 'always',
    },
    paint: { 'text-color': token('--ink', '#1a1f1c'), 'text-halo-color': surface, 'text-halo-width': 2 },
  });
  const set = (id: string, features: GeoJSON.Feature[]): void => {
    void map.getSource<GeoJSONSource>(id)?.setData({ type: 'FeatureCollection', features });
  };
  return {
    setLines: (lines) => {
      set(
        LINES,
        lines
          .filter((l) => l.track.length > 1)
          .map(({ color, track }) => ({
            type: 'Feature',
            properties: { color },
            geometry: {
              type: 'LineString',
              coordinates: Array.from(track.lon, (lon, i) => [lon, track.lat[i] ?? 0]),
            },
          })),
      );
    },
    setHeads: (heads) => {
      set(
        HEADS,
        heads.map(({ color, name, lat, lon }) => ({
          type: 'Feature',
          properties: { color, name },
          geometry: { type: 'Point', coordinates: [lon, lat] },
        })),
      );
    },
    remove: () => {
      try {
        for (const id of [`${HEADS}-name`, HEADS, LINES, `${LINES}-casing`]) if (map.getLayer(id)) map.removeLayer(id);
        for (const id of [HEADS, LINES]) if (map.getSource(id)) map.removeSource(id);
      } catch {
        // Газрын зураг аль хэдийн устсан (unmount) — арилгах зүйлгүй.
      }
    },
  };
}
