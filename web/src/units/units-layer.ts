// Машины давхарга: circle layer (HTML marker биш — docs/15), store өөрчлөгдөхөд кадр тутамд нэг л удаа setData.
// «Төрөл» харагдац (дизайн систем UnitBadge): дугуйн өнгө = машины өнгө, icon = төрөл, булангийн цэг = төлөв.
import type { GeoJSONSource, Map as MlMap, MapLayerMouseEvent } from 'maplibre-gl';
import { attachIconImages } from './icon-image';
import { toFeatureCollection, type UnitsStore } from './units-store';

export const UNITS_SOURCE = 'units';
export const UNITS_LAYER = 'units-circle';
export const TYPE_LAYER = 'units-type';
const TYPE_ICON_LAYER = 'units-type-icon';
const TYPE_PIP_LAYER = 'units-type-pip';

export type UnitsView = 'status' | 'type';
const LAYERS_OF: Record<UnitsView, readonly string[]> = {
  status: [UNITS_LAYER],
  type: [TYPE_LAYER, TYPE_ICON_LAYER, TYPE_PIP_LAYER],
};

export interface UnitsLayer {
  setView: (view: UnitsView) => void;
  detach: () => void;
}

/** Төлөвийн өнгө дизайн системийн token-оос (MapLibre CSS хувьсагч уншдаггүй тул нэг удаа тооцоолж өгнө). */
export function statusPaint(read: (name: string) => string): unknown[] {
  const v = (name: string, fallback: string): string => read(name).trim() || fallback;
  return [
    'match',
    ['get', 'status'],
    'moving',
    v('--status-moving', '#15803d'),
    'stopped',
    v('--status-stopped', '#2257c9'),
    v('--status-offline', '#6b736d'),
  ];
}
const cssVar = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name);
const STATUS_LABEL: Record<string, string> = { moving: 'Явж байна', stopped: 'Зогссон', offline: 'Холбогдоогүй' };
/** Холболтгүй машин бүдэг — хуучирсан байршил «амьд» мэт харагдахгүй (дизайн систем). */
const OFFLINE_DIM = ['match', ['get', 'status'], 'offline', 0.55, 1];

/**
 * Давхаргуудыг нэмж, store-ийг сонсоно. `view` — эхний харагдац; `setView`-ээр солино. `onSelect` — машин дээр
 * дарахад. `detach` нь сонсохоо болино.
 */
export function attachUnitsLayer(
  map: MlMap,
  store: UnitsStore,
  popup: (html: string, at: [number, number]) => void,
  onSelect?: (unitId: string) => void,
  view: UnitsView = 'type',
): UnitsLayer {
  const detachImages = attachIconImages(map);
  const surface = cssVar('--surface-raised').trim() || '#ffffff';
  const data = (): ReturnType<typeof toFeatureCollection> =>
    toFeatureCollection(store.getState().units, store.getState().info);
  const visible = (v: UnitsView, id: string): 'visible' | 'none' => (LAYERS_OF[v].includes(id) ? 'visible' : 'none');
  map.addSource(UNITS_SOURCE, { type: 'geojson', data: data() });
  map.addLayer({
    id: UNITS_LAYER,
    type: 'circle',
    source: UNITS_SOURCE,
    layout: { visibility: visible(view, UNITS_LAYER) },
    paint: {
      'circle-color': statusPaint(cssVar) as unknown as string,
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 4, 10, 7, 14, 9],
      'circle-stroke-color': surface,
      'circle-stroke-width': 1.5,
    },
  });
  map.addLayer({
    id: TYPE_LAYER,
    type: 'circle',
    source: UNITS_SOURCE,
    layout: { visibility: visible(view, TYPE_LAYER) },
    paint: {
      'circle-color': ['get', 'color'],
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 5, 9, 9, 12, 13],
      'circle-stroke-color': cssVar('--border-strong').trim() || '#8a918c',
      'circle-stroke-width': 1,
      'circle-opacity': OFFLINE_DIM as unknown as number,
      'circle-stroke-opacity': OFFLINE_DIM as unknown as number,
    },
  });
  // Icon жижиг дугуйнд уншигдахгүй — 9-өөс дээш zoom-д л.
  map.addLayer({
    id: TYPE_ICON_LAYER,
    type: 'symbol',
    source: UNITS_SOURCE,
    minzoom: 9,
    layout: {
      visibility: visible(view, TYPE_ICON_LAYER),
      'icon-image': ['get', 'img'],
      'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.8, 12, 1.1],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
    paint: { 'icon-opacity': OFFLINE_DIM as unknown as number },
  });
  map.addLayer({
    id: TYPE_PIP_LAYER,
    type: 'circle',
    source: UNITS_SOURCE,
    layout: { visibility: visible(view, TYPE_PIP_LAYER) },
    paint: {
      'circle-color': statusPaint(cssVar) as unknown as string,
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 2.5, 9, 3.5, 12, 4.5],
      'circle-translate': ['interpolate', ['linear'], ['zoom'], 4, ['literal', [4, -4]], 9, ['literal', [7, -7]], 12, ['literal', [10, -10]]],
      'circle-stroke-color': surface,
      'circle-stroke-width': 1.5,
    },
  });

  // Олон шинэчлэл нэг кадрт ирвэл setData нэг л удаа (docs/15).
  let frame = 0;
  const unsubscribe = store.subscribe(() => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      void map.getSource<GeoJSONSource>(UNITS_SOURCE)?.setData(data());
    });
  });

  const onClick = (e: MapLayerMouseEvent): void => {
    const f = e.features?.[0];
    if (!f || f.geometry.type !== 'Point') return;
    const p = f.properties as { id?: string; name?: string; plate?: string; status?: string; speed?: number; time?: string };
    const [lon, lat] = f.geometry.coordinates as [number, number];
    // Нэр байхгүй (бүртгэл ачаалагдаагүй) бол ID-ийн эхний хэсэг.
    const title = p.name ? p.name : (p.id ?? '').slice(0, 8);
    popup(
      `<div class="unit-pop"><div class="unit-pop__title" title="${escapeHtml(p.id ?? '')}">${escapeHtml(title)}` +
        (p.plate ? ` <span class="unit-pop__plate nm-num">${escapeHtml(p.plate)}</span>` : '') +
        `</div>` +
        `<div>${escapeHtml(STATUS_LABEL[p.status ?? ''] ?? '')}` +
        // Холбогдоогүй машины сүүлийн хурд одоогийнх биш — харуулахгүй.
        (p.status === 'offline' ? '' : ` · <span class="nm-num">${String(p.speed ?? 0)}</span> км/ц`) +
        `</div><div class="unit-pop__time nm-num">${escapeHtml(formatTime(p.time))}</div></div>`,
      [lon, lat],
    );
    if (p.id) onSelect?.(p.id);
  };
  const pointer = (): void => {
    map.getCanvas().style.cursor = 'pointer';
  };
  const unpointer = (): void => {
    map.getCanvas().style.cursor = '';
  };
  const clickable = [UNITS_LAYER, TYPE_LAYER];
  for (const id of clickable) {
    map.on('click', id, onClick);
    map.on('mouseenter', id, pointer);
    map.on('mouseleave', id, unpointer);
  }

  return {
    setView: (v) => {
      for (const id of [...LAYERS_OF.status, ...LAYERS_OF.type]) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible(v, id));
      }
    },
    detach: () => {
      unsubscribe();
      if (frame) cancelAnimationFrame(frame);
      detachImages();
      for (const id of clickable) {
        map.off('click', id, onClick);
        map.off('mouseenter', id, pointer);
        map.off('mouseleave', id, unpointer);
      }
    },
  };
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`);
}

function formatTime(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('mn-MN', { hour12: false });
}
