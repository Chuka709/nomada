import type { GeoJSONSource, Map as MlMap } from 'maplibre-gl';
import { firstUnitLayer, token } from '@/track/track-layer';
import type { Trail } from './multi';

const TRAIL = 'trail';

/** Машины доогуур ул мөрийн шугам. Буцаах функц нь `trail`-ийг дахин зурна. */
export function attachTrail(map: MlMap, trail: Trail): () => void {
  const data = (): GeoJSON.Feature => ({
    type: 'Feature',
    properties: {},
    geometry: { type: 'MultiLineString', coordinates: trail.lines() },
  });
  const before = firstUnitLayer(map);
  const layout = { 'line-join': 'round', 'line-cap': 'round' } as const;
  map.addSource(TRAIL, { type: 'geojson', data: data() });
  map.addLayer(
    {
      id: `${TRAIL}-casing`,
      type: 'line',
      source: TRAIL,
      layout,
      paint: { 'line-color': token('--surface', '#ffffff'), 'line-width': 7 },
    },
    before,
  );
  map.addLayer(
    {
      id: TRAIL,
      type: 'line',
      source: TRAIL,
      layout,
      paint: { 'line-color': token('--brand', '#0b6b5b'), 'line-width': 4 },
    },
    before,
  );
  return () => {
    void map.getSource<GeoJSONSource>(TRAIL)?.setData(data());
  };
}
