// Геозон зурах/засах давхарга: хүрээ, орой (чирнэ), ирмэгийн дунд цэг (чирэхэд шинэ орой), тойргийн радиусын бариул.
// Төлөвийг өөрчлөхгүй — үйлдлийг `dispatch`-аар reducer руу дамжуулж, `render`-ээр зурна.
import type { GeoJSONSource, Map as MlMap, MapLayerMouseEvent, MapMouseEvent, MapTouchEvent } from 'maplibre-gl';
import type { EditorAction, EditorState } from './editor-state';
import { token } from './geofence-layer';
import { type LngLat, radiusHandle, shapeRing } from './geometry';

const AREA = 'geo-edit-area';
const LINE = 'geo-edit-line';
const DOTS = 'geo-edit-dots';
const HIT = 'geo-edit-hit';
/** Давхар даралтын хоёр дахь click ижил цэг нэмэхгүй (px). */
const SAME_PX = 5;

const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features });
const at = (e: { lngLat: { wrap: () => { lng: number; lat: number } } }): LngLat => {
  const p = e.lngLat.wrap();
  return [Number(p.lng.toFixed(7)), Number(p.lat.toFixed(7))];
};
const dot = (role: string, index: number, p: LngLat, on = false): GeoJSON.Feature => ({
  type: 'Feature',
  properties: { role, index, on },
  geometry: { type: 'Point', coordinates: p },
});

export interface EditorLayer {
  render: (state: EditorState, color: string) => void;
  detach: () => void;
}

export function attachEditorLayer(map: MlMap, dispatch: (a: EditorAction) => void): EditorLayer {
  let state: EditorState | null = null;
  let cursor: LngLat | null = null;
  const surface = token('--surface', '#ffffff');

  for (const id of [AREA, LINE, DOTS]) map.addSource(id, { type: 'geojson', data: fc([]) });
  map.addLayer({ id: AREA, type: 'fill', source: AREA, paint: { 'fill-opacity': 0.16 } });
  map.addLayer({
    id: LINE,
    type: 'line',
    source: LINE,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-width': 2, 'line-opacity': ['case', ['get', 'soft'], 0.6, 1] },
  });
  map.addLayer({
    id: DOTS,
    type: 'circle',
    source: DOTS,
    paint: {
      'circle-radius': ['case', ['==', ['get', 'role'], 'mid'], 4, ['get', 'on'], 8, 6.5],
      'circle-stroke-width': ['case', ['==', ['get', 'role'], 'mid'], 1.5, 2.5],
      'circle-opacity': ['case', ['==', ['get', 'role'], 'mid'], 0.8, 1],
    },
  });
  // Үл үзэгдэх том бай: хуруу, хулганаар барихад амар.
  map.addLayer({ id: HIT, type: 'circle', source: DOTS, paint: { 'circle-radius': 14, 'circle-opacity': 0 } });

  const drawLine = (): void => {
    if (!state) return;
    const { shape, drawing } = state;
    const lines: GeoJSON.Feature[] = [];
    const add = (coordinates: LngLat[], soft: boolean): void => {
      if (coordinates.length > 1) {
        lines.push({ type: 'Feature', properties: { soft }, geometry: { type: 'LineString', coordinates } });
      }
    };
    const ring = shapeRing(shape);
    if (ring && !drawing) add(ring, shape.kind === 'corridor');
    if (shape.kind === 'corridor' || (drawing && shape.kind === 'polygon')) add(shape.points, false);
    const last = shape.points.at(-1);
    // Дараагийн цэг хаана очихыг хулганыг дагасан шугамаар.
    if (drawing && last && cursor) {
      const first = shape.points[0];
      add(shape.kind === 'polygon' && first && shape.points.length > 1 ? [last, cursor, first] : [last, cursor], true);
    }
    void map.getSource<GeoJSONSource>(LINE)?.setData(fc(lines));
  };

  const nearest = (e: MapMouseEvent | MapTouchEvent): { role: string; index: number } | null => {
    const hits = map.queryRenderedFeatures(e.point, { layers: [HIT] });
    // Давхцвал орой (төв) давуу: холоос жижиг тойргийн төв, радиусын бариул нэг цэгт байдаг.
    const f =
      hits.find((h) => h.properties.role === 'vertex') ?? hits.find((h) => h.properties.role !== 'mid') ?? hits[0];
    return f ? { role: String(f.properties.role), index: Number(f.properties.index) } : null;
  };

  let drag: { role: string; index: number; started: boolean } | null = null;
  const down = (e: MapMouseEvent | MapTouchEvent): void => {
    if (!state || state.drawing) return;
    if ('points' in e ? e.points.length > 1 : e.originalEvent.button !== 0) return;
    const hit = nearest(e);
    if (!hit) return;
    e.preventDefault();
    drag = { ...hit, started: false };
    if (hit.role === 'vertex') dispatch({ type: 'select', index: hit.index });
  };
  const move = (e: MapMouseEvent | MapTouchEvent): void => {
    if (drag) {
      if (!drag.started) {
        drag.started = true;
        if (drag.role === 'mid') {
          dispatch({ type: 'insert', index: drag.index, at: at(e) });
          drag.role = 'vertex';
          return;
        }
        dispatch({ type: 'grab' });
      }
      dispatch(drag.role === 'radius' ? { type: 'resize', at: at(e) } : { type: 'move', index: drag.index, at: at(e) });
      return;
    }
    if (state?.drawing) {
      cursor = at(e);
      drawLine();
      map.getCanvas().style.cursor = 'crosshair';
    } else map.getCanvas().style.cursor = nearest(e) ? 'move' : '';
  };
  // Газрын зургийн гадна тавьсан ч чирэлт дуусна.
  const up = (): void => {
    drag = null;
  };
  const click = (e: MapMouseEvent): void => {
    if (!state) return;
    const hit = nearest(e);
    if (state.drawing) {
      const last = state.shape.points.at(-1);
      const px = last && map.project(last);
      if (px && Math.hypot(px.x - e.point.x, px.y - e.point.y) < SAME_PX) return;
      if (hit?.role === 'vertex' && hit.index === 0 && state.shape.kind === 'polygon') dispatch({ type: 'finish' });
      else dispatch({ type: 'add', at: at(e) });
    } else if (hit?.role === 'mid') dispatch({ type: 'insert', index: hit.index, at: at(e) });
    else if (!hit) dispatch({ type: 'select', index: null });
  };
  const dbl = (e: MapMouseEvent): void => {
    e.preventDefault();
    dispatch({ type: 'finish' });
  };
  const menu = (e: MapMouseEvent | MapLayerMouseEvent): void => {
    const hit = nearest(e);
    if (hit?.role === 'vertex') dispatch({ type: 'remove', index: hit.index });
  };
  map.on('mousedown', down);
  map.on('touchstart', down);
  map.on('mousemove', move);
  map.on('touchmove', move);
  map.on('click', click);
  map.on('dblclick', dbl);
  map.on('contextmenu', menu);
  window.addEventListener('mouseup', up);
  window.addEventListener('touchend', up);
  window.addEventListener('touchcancel', up);

  return {
    render: (next, color) => {
      state = next;
      const { shape, drawing, selected } = next;
      if (!drawing) cursor = null;
      const ring = shapeRing(shape);
      void map
        .getSource<GeoJSONSource>(AREA)
        ?.setData(
          fc(ring ? [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } }] : []),
        );
      drawLine();
      const dots: GeoJSON.Feature[] = [];
      if (!drawing && shape.kind !== 'circle') {
        const n = shape.points.length;
        shape.points.forEach((p, i) => {
          const q = shape.points[(i + 1) % n];
          if (!q || (shape.kind === 'corridor' && i === n - 1)) return;
          dots.push(dot('mid', i + 1, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]));
        });
      }
      shape.points.forEach((p, i) => dots.push(dot('vertex', i, p, i === selected)));
      const center = shape.points[0];
      if (shape.kind === 'circle' && center) dots.push(dot('radius', 0, radiusHandle(center, shape.radius)));
      void map.getSource<GeoJSONSource>(DOTS)?.setData(fc(dots));
      map.setPaintProperty(AREA, 'fill-color', color);
      map.setPaintProperty(LINE, 'line-color', color);
      map.setPaintProperty(DOTS, 'circle-stroke-color', color);
      map.setPaintProperty(DOTS, 'circle-color', ['case', ['get', 'on'], color, surface]);
    },
    detach: () => {
      window.removeEventListener('mouseup', up);
      window.removeEventListener('touchend', up);
      window.removeEventListener('touchcancel', up);
      try {
        map.off('mousedown', down);
        map.off('touchstart', down);
        map.off('mousemove', move);
        map.off('touchmove', move);
        map.off('click', click);
        map.off('dblclick', dbl);
        map.off('contextmenu', menu);
        map.getCanvas().style.cursor = '';
        for (const id of [HIT, DOTS, LINE, AREA]) if (map.getLayer(id)) map.removeLayer(id);
        for (const id of [DOTS, LINE, AREA]) if (map.getSource(id)) map.removeSource(id);
      } catch {
        // Газрын зураг аль хэдийн устсан (unmount).
      }
    },
  };
}
