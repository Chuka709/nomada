// Хамрах хүрээний нүднүүд. «Сүлжээгүй» нь өнгөнөөс гадна ташуу зураастай: өнгө ялгадаггүй хүнд ч танигдана.
import type { GeoJSONSource, Map as MlMap } from 'maplibre-gl';
import { type Cell, colorOf, levelOf, LEVELS } from './coverage-api';

const CELLS = 'coverage';
const HATCH = 'coverage-hatch';
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

/** 8×8 давтагдах ташуу зураас. */
function hatch(): { width: number; height: number; data: Uint8Array } {
  const size = 8;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if ((x + y) % size < 2) data.set([255, 255, 255, 200], (y * size + x) * 4);
    }
  }
  return { width: size, height: size, data };
}

export function attachCoverageLayer(map: MlMap, onCell: (cell: Cell, at: [number, number]) => void) {
  let cells = new Map<string, Cell>();
  // Замын нэр, тоо нүдний дээр уншигдана.
  const labels = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
  map.addSource(CELLS, { type: 'geojson', data: EMPTY });
  map.addImage(HATCH, hatch());
  const color = ['match', ['get', 'level'], ...LEVELS.flatMap((l) => [l.key, l.color]), colorOf('unknown')];
  map.addLayer(
    {
      id: CELLS,
      type: 'fill',
      source: CELLS,
      paint: { 'fill-color': color as unknown as string, 'fill-opacity': 0.62 },
    },
    labels,
  );
  map.addLayer(
    {
      id: HATCH,
      type: 'fill',
      source: CELLS,
      filter: ['==', ['get', 'level'], 'none'],
      paint: { 'fill-pattern': HATCH },
    },
    labels,
  );
  map.addLayer(
    { id: `${CELLS}-line`, type: 'line', source: CELLS, paint: { 'line-color': '#ffffff', 'line-width': 1 } },
    labels,
  );
  map.on('click', CELLS, (e) => {
    const cell = cells.get(String(e.features?.[0]?.properties['id']));
    if (cell) onCell(cell, [e.lngLat.lng, e.lngLat.lat]);
  });
  map.on('mouseenter', CELLS, () => {
    map.getCanvas().style.cursor = 'pointer';
  });
  map.on('mouseleave', CELLS, () => {
    map.getCanvas().style.cursor = '';
  });
  return {
    show: (list: readonly Cell[]): void => {
      cells = new Map(list.map((c) => [c.id, c]));
      void map.getSource<GeoJSONSource>(CELLS)?.setData({
        type: 'FeatureCollection',
        features: list.map((c) => ({
          type: 'Feature',
          properties: { id: c.id, level: levelOf(c) },
          geometry: { type: 'Polygon', coordinates: [[...c.ring, ...c.ring.slice(0, 1)]] },
        })),
      });
    },
  };
}
