// Машины давхарга: circle layer (HTML marker биш — docs/15), store өөрчлөгдөхөд setData-г хязгаарлана.
// «Төрөл» харагдац (дизайн систем UnitBadge): дугуйн өнгө = машины өнгө, icon = төрөл, булангийн цэг = төлөв.
// Бүлэглэлт: ойролцоо машинууд нэг бөмбөлөг (тоо + төлөвийн цагираг). Сонгосон машин бүлэгт орохгүй —
// тусдаа «pinned» source-д байна.
import type { FilterSpecification, GeoJSONSource, Map as MlMap, MapLayerMouseEvent } from 'maplibre-gl';
import { UNIT_STATUS_LABEL } from '@/ui/unit-visuals';
import { distance, speedUnit } from '@/ui/units';
import { attachClusterImages, ringImageExpression, RING_STATUSES } from './cluster-image';
import { attachIconImages } from './icon-image';
import { SPIDER_MAX, spiderOffsets } from './spider';
import { toFeatureCollection, type UnitProps, type UnitsStore } from './units-store';

export const UNITS_SOURCE = 'units';
const PINNED_SOURCE = 'units-pinned';
const SPIDER_SOURCE = 'units-spider';
const SPIDER_LEG_LAYER = 'units-spider-leg';
export const UNITS_LAYER = 'units-circle';
export const TYPE_LAYER = 'units-type';
const TYPE_ICON_LAYER = 'units-type-icon';
const TYPE_PIP_LAYER = 'units-type-pip';
export const CLUSTER_LAYER = 'units-cluster';
const PIN = '-pinned';
const SPIDER = '-spider';
const SUFFIX = /-(pinned|spider)$/;

/** Бүлэглэх хамгийн их zoom ба радиус (px) — түүнээс ойр машин бүр тусдаа. */
export const CLUSTER_MAX_ZOOM = 15;
export const CLUSTER_RADIUS = 50;
/** Ийм олон машинтай бол setData-г 1 сек-д нэг удаа (бүлэглэлтийг дахин тооцох ачаалал). */
export const THROTTLE_ABOVE = 1000;
export const THROTTLE_MS = 1000;

export type UnitsView = 'status' | 'type';
const VIEW_LAYERS: Record<UnitsView, readonly string[]> = {
  status: [UNITS_LAYER],
  type: [TYPE_LAYER, TYPE_ICON_LAYER, TYPE_PIP_LAYER],
};
const allUnitLayers = (): string[] =>
  [...VIEW_LAYERS.status, ...VIEW_LAYERS.type].flatMap((id) => [id, id + PIN, id + SPIDER]);

export interface UnitsLayer {
  setView: (view: UnitsView) => void;
  /** Бүлэглэлтийг асаах/унтраах. */
  setClustered: (on: boolean) => void;
  /** Бүлэгт оруулахгүй (үргэлж харагдах) машин — сонгосон машин. */
  setPinned: (unitId: string | null) => void;
  /** Зөвхөн эдгээр машин (жагсаалтын шүүлт) ба сонгосон нь харагдана; `null` — бүгд. */
  setVisible: (ids: ReadonlySet<string> | null) => void;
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
    'idle',
    v('--status-idle', '#a65a05'),
    'stopped',
    v('--status-stopped', '#2257c9'),
    'no_gps',
    v('--status-no-gps', '#8b2fa0'),
    v('--status-offline', '#6b736d'),
  ];
}
const cssVar = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name);
const token = (name: string, fallback: string): string => cssVar(name).trim() || fallback;
/** Холболтгүй, GPS-гүй машин бүдэг — хуучирсан байршил «амьд» мэт харагдахгүй (дизайн систем). */
const OFFLINE_DIM = ['match', ['get', 'status'], ['offline', 'no_gps'], 0.55, 1];
const NOT_CLUSTER: FilterSpecification = ['!', ['has', 'point_count']];
const IS_CLUSTER: FilterSpecification = ['has', 'point_count'];

/** Бүлгийн бөмбөлөгт төлөв бүрийн тоо (clusterProperties). */
const countOf = (status: string): unknown[] => ['+', ['case', ['==', ['get', 'status'], status], 1, 0]];

/** GeoJSON-ийг бүлэглэх ба pinned хэсэгт хуваана. */
export function splitPinned<T extends { features: { properties: { id: string } }[] }>(
  fc: T,
  pinned: string | null,
  only: ReadonlySet<string> | null = null,
): { rest: T; pinnedFc: T } {
  if (only) {
    fc = { ...fc, features: fc.features.filter((f) => only.has(f.properties.id) || f.properties.id === pinned) };
  }
  if (!pinned) return { rest: fc, pinnedFc: { ...fc, features: [] } };
  return {
    rest: { ...fc, features: fc.features.filter((f) => f.properties.id !== pinned) },
    pinnedFc: { ...fc, features: fc.features.filter((f) => f.properties.id === pinned) },
  };
}

/**
 * Давхаргуудыг нэмж, store-ийг сонсоно. `view` — эхний харагдац; `clustered` — бүлэглэх эсэх. `onSelect` —
 * машин дээр дарахад.
 */
export function attachUnitsLayer(
  map: MlMap,
  store: UnitsStore,
  /** Хулгана машин дээр очиход товч мэдээлэл; `null` — нуух. */
  tooltip: (html: string | null, at: [number, number]) => void,
  onSelect?: (unitId: string) => void,
  view: UnitsView = 'type',
  clustered = true,
): UnitsLayer {
  const surface = token('--surface-raised', '#ffffff');
  // Шинэ зураг нэмэгдвэл (MapLibre 6 тэр tile-ийг зураггүй байрлуулсан байж болно) дараагийн кадрт дахин setData.
  // Зураг нэг л удаа нэмэгддэг тул давталт үүсэхгүй.
  const relayout = (): void => {
    schedule();
  };
  const detachImages = attachIconImages(map, relayout);
  const detachRings = attachClusterImages(
    map,
    {
      moving: token('--status-moving', '#15803d'),
      idle: token('--status-idle', '#a65a05'),
      stopped: token('--status-stopped', '#2257c9'),
      no_gps: token('--status-no-gps', '#8b2fa0'),
      offline: token('--status-offline', '#6b736d'),
      surface,
    },
    relayout,
  );
  let pinned: string | null = null;
  let only: ReadonlySet<string> | null = null;
  let current = view;
  const split = (): ReturnType<typeof splitPinned<ReturnType<typeof toFeatureCollection>>> =>
    splitPinned(toFeatureCollection(store.getState().units, store.getState().info), pinned, only);
  const visible = (v: UnitsView, id: string): 'visible' | 'none' =>
    VIEW_LAYERS[v].includes(id.replace(SUFFIX, '')) ? 'visible' : 'none';

  const first = split();
  map.addSource(UNITS_SOURCE, {
    type: 'geojson',
    data: first.rest,
    cluster: clustered,
    clusterMaxZoom: CLUSTER_MAX_ZOOM,
    clusterRadius: CLUSTER_RADIUS,
    clusterProperties: Object.fromEntries(RING_STATUSES.map((s) => [s, countOf(s)])),
  });
  map.addSource(PINNED_SOURCE, { type: 'geojson', data: first.pinnedFc });
  map.addSource(SPIDER_SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });

  const addUnitLayers = (source: string, suffix: string, filter?: FilterSpecification): void => {
    const f = filter ? { filter } : {};
    map.addLayer({
      id: UNITS_LAYER + suffix,
      type: 'circle',
      source,
      ...f,
      layout: { visibility: visible(view, UNITS_LAYER) },
      paint: {
        'circle-color': statusPaint(cssVar) as unknown as string,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 4, 10, 7, 14, 9],
        'circle-stroke-color': surface,
        'circle-stroke-width': 1.5,
      },
    });
    map.addLayer({
      id: TYPE_LAYER + suffix,
      type: 'circle',
      source,
      ...f,
      layout: { visibility: visible(view, TYPE_LAYER) },
      paint: {
        'circle-color': ['get', 'color'],
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 5, 9, 9, 12, 13],
        'circle-stroke-color': token('--border-strong', '#8a918c'),
        'circle-stroke-width': 1,
        'circle-opacity': OFFLINE_DIM as unknown as number,
        'circle-stroke-opacity': OFFLINE_DIM as unknown as number,
      },
    });
    // Icon жижиг дугуйнд уншигдахгүй — 9-өөс дээш zoom-д л.
    map.addLayer({
      id: TYPE_ICON_LAYER + suffix,
      type: 'symbol',
      source,
      ...f,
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
      id: TYPE_PIP_LAYER + suffix,
      type: 'circle',
      source,
      ...f,
      layout: { visibility: visible(view, TYPE_PIP_LAYER) },
      paint: {
        'circle-color': statusPaint(cssVar) as unknown as string,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 2.5, 9, 3.5, 12, 4.5],
        'circle-translate': [
          'interpolate',
          ['linear'],
          ['zoom'],
          4,
          ['literal', [4, -4]],
          9,
          ['literal', [7, -7]],
          12,
          ['literal', [10, -10]],
        ],
        'circle-stroke-color': surface,
        'circle-stroke-width': 1.5,
      },
    });
  };

  // Бүлгийн бөмбөлөг: зураг (гадаргуу + төлөвийн цагираг) ба тоо нэг symbol layer-т.
  map.addLayer({
    id: CLUSTER_LAYER,
    type: 'symbol',
    source: UNITS_SOURCE,
    filter: IS_CLUSTER,
    layout: {
      'icon-image': ringImageExpression() as unknown as string,
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'text-field': ['get', 'point_count_abbreviated'],
      'text-font': ['Noto Sans Bold'],
      'text-size': ['step', ['get', 'point_count'], 12, 100, 13],
      'text-allow-overlap': true,
      'text-ignore-placement': true,
    },
    paint: { 'text-color': token('--ink', '#18201b') },
  });
  addUnitLayers(UNITS_SOURCE, '', NOT_CLUSTER);
  // Дэлгэсэн машинууд: төв рүү нимгэн шугам + машин.
  map.addLayer({
    id: SPIDER_LEG_LAYER,
    type: 'line',
    source: SPIDER_SOURCE,
    filter: ['==', ['geometry-type'], 'LineString'],
    paint: { 'line-color': token('--ink-muted', '#5b635d'), 'line-width': 1, 'line-opacity': 0.7 },
  });
  addUnitLayers(SPIDER_SOURCE, SPIDER, ['==', ['geometry-type'], 'Point']);
  // Сонгосон машин бүх зүйлийн дээр.
  addUnitLayers(PINNED_SOURCE, PIN);

  // setData: цөөн машинтай бол кадр тутамд нэг удаа; олон бол 1 сек-д нэг удаа (бүлэглэлт дахин тооцоологдоно).
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastSet = 0;
  const flush = (): void => {
    frame = 0;
    timer = undefined;
    lastSet = Date.now();
    const s = split();
    void map.getSource<GeoJSONSource>(UNITS_SOURCE)?.setData(s.rest);
    void map.getSource<GeoJSONSource>(PINNED_SOURCE)?.setData(s.pinnedFc);
  };
  const schedule = (): void => {
    if (frame || timer) return;
    const wait = store.getState().units.size > THROTTLE_ABOVE ? lastSet + THROTTLE_MS - Date.now() : 0;
    if (wait > 0) timer = setTimeout(flush, wait);
    else frame = requestAnimationFrame(flush);
  };
  const unsubscribe = store.subscribe(schedule);

  const onUnitClick = (e: MapLayerMouseEvent): void => {
    const id = (e.features?.[0]?.properties as { id?: string } | undefined)?.id;
    hideTooltip();
    if (id) onSelect?.(id);
  };
  // Давхцсан машин дээгүүр гүйлгэхэд mouseenter дахин ирэхгүй тул mousemove-оор машин солигдсоныг мэднэ.
  let hovered: string | null = null;
  const hideTooltip = (): void => {
    hovered = null;
    tooltip(null, [0, 0]);
  };
  const onUnitHover = (e: MapLayerMouseEvent): void => {
    const f = e.features?.[0];
    if (!f || f.geometry.type !== 'Point') return;
    const p = f.properties as Partial<UnitProps>;
    if (!p.id || p.id === hovered) return;
    hovered = p.id;
    // Нэр байхгүй (бүртгэл ачаалагдаагүй) бол ID-ийн эхний хэсэг.
    tooltip(
      `<div class="unit-pop"><div class="unit-pop__title">${escapeHtml(p.name || p.id.slice(0, 8))}` +
        (p.plate && p.plate !== p.name ? ` <span class="unit-pop__plate nm-num">${escapeHtml(p.plate)}</span>` : '') +
        `</div><div>${escapeHtml(p.status ? UNIT_STATUS_LABEL[p.status] : '')}` +
        // Холбогдоогүй, GPS-гүй машины сүүлийн хурд одоогийнх биш — харуулахгүй.
        (p.status === 'offline' || p.status === 'no_gps'
          ? ''
          : ` · <span class="nm-num">${String(Math.round(distance(p.speed ?? 0)))}</span> ${speedUnit()}`) +
        `</div></div>`,
      f.geometry.coordinates as [number, number],
    );
  };
  // Дэлгэсэн бүлэг: тэр бөмбөлгийг нууж, машинуудыг төвийг тойруулан харуулна. Zoom өөрчлөгдөх, хоосон газар
  // дарах эсвэл машин сонгоход хаагдана (пикселийн офсет zoom-оос хамаарна).
  let spiderOpen = false;
  const closeSpider = (): void => {
    if (!spiderOpen) return;
    spiderOpen = false;
    void map.getSource<GeoJSONSource>(SPIDER_SOURCE)?.setData({ type: 'FeatureCollection', features: [] });
    map.setFilter(CLUSTER_LAYER, IS_CLUSTER);
  };
  const openSpider = (clusterId: number, center: [number, number]): void => {
    const source = map.getSource<GeoJSONSource>(UNITS_SOURCE);
    if (!source) return;
    source
      .getClusterLeaves(clusterId, SPIDER_MAX, 0)
      .then((leaves) => {
        closeSpider();
        const c = map.project(center);
        const offsets = spiderOffsets(leaves.length);
        const features: GeoJSON.Feature[] = [];
        leaves.forEach((leaf, i) => {
          const [dx, dy] = offsets[i] ?? [0, 0];
          const at = map.unproject([c.x + dx, c.y + dy]);
          const pos: [number, number] = [at.lng, at.lat];
          features.push({
            type: 'Feature',
            properties: {},
            geometry: { type: 'LineString', coordinates: [center, pos] },
          });
          features.push({
            type: 'Feature',
            properties: leaf.properties,
            geometry: { type: 'Point', coordinates: pos },
          });
        });
        void map.getSource<GeoJSONSource>(SPIDER_SOURCE)?.setData({ type: 'FeatureCollection', features });
        map.setFilter(CLUSTER_LAYER, ['all', ['has', 'point_count'], ['!=', ['get', 'cluster_id'], clusterId]]);
        spiderOpen = true;
      })
      .catch(() => {
        // Бүлэг шинэчлэлтээр алга болсон — юу ч хийхгүй.
      });
  };
  // Бөмбөлөг дээр дарахад тэр бүлэг задрах хүртэл томруулна. Хамгийн их zoom-д ч задрахгүй (машинууд нэг цэг
  // дээр) бол тойруулж дэлгэнэ.
  const onClusterClick = (e: MapLayerMouseEvent): void => {
    const f = e.features?.[0];
    const id = (f?.properties as { cluster_id?: number } | undefined)?.cluster_id;
    if (!f || f.geometry.type !== 'Point' || id === undefined) return;
    const center = f.geometry.coordinates as [number, number];
    map
      .getSource<GeoJSONSource>(UNITS_SOURCE)
      ?.getClusterExpansionZoom(id)
      .then((zoom) => {
        if (zoom > CLUSTER_MAX_ZOOM || map.getZoom() >= CLUSTER_MAX_ZOOM) openSpider(id, center);
        else map.easeTo({ center, zoom });
      })
      .catch(() => {
        // Бүлэг шинэчлэлтээр алга болсон — юу ч хийхгүй.
      });
  };
  const pointer = (): void => {
    map.getCanvas().style.cursor = 'pointer';
  };
  const unpointer = (): void => {
    map.getCanvas().style.cursor = '';
  };
  const clickable = [UNITS_LAYER, TYPE_LAYER].flatMap((id) => [id, id + PIN, id + SPIDER]);
  for (const id of clickable) {
    map.on('click', id, onUnitClick);
    map.on('mousemove', id, onUnitHover);
    map.on('mouseleave', id, hideTooltip);
  }
  map.on('click', CLUSTER_LAYER, onClusterClick);
  // Хоосон газар дарахад дэлгэснийг хаана (машин, бөмбөлөг дээр дарсан бол үгүй).
  const onMapClick = (e: MapLayerMouseEvent): void => {
    if (!spiderOpen) return;
    const layers = [...clickable, CLUSTER_LAYER].filter((id) => map.getLayer(id));
    if (map.queryRenderedFeatures(e.point, { layers }).length === 0) closeSpider();
  };
  map.on('click', onMapClick);
  map.on('zoomstart', closeSpider);
  for (const id of [...clickable, CLUSTER_LAYER]) {
    map.on('mouseenter', id, pointer);
    map.on('mouseleave', id, unpointer);
  }

  return {
    setView: (v) => {
      current = v;
      for (const id of allUnitLayers()) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible(current, id));
      }
    },
    setClustered: (on) => {
      void map
        .getSource<GeoJSONSource>(UNITS_SOURCE)
        ?.setClusterOptions({ cluster: on, clusterMaxZoom: CLUSTER_MAX_ZOOM, clusterRadius: CLUSTER_RADIUS });
    },
    setVisible: (ids) => {
      if (ids === only) return;
      // Шүүлт бодит цагаар дахин тооцогдоход бүрэлдэхүүн ижил бол зургийг дахин зурахгүй, дэлгэсэн бүлгийг хаахгүй.
      const same = ids !== null && only !== null && ids.size === only.size && [...ids].every((x) => only?.has(x));
      only = ids;
      if (same) return;
      closeSpider();
      schedule();
    },
    setPinned: (unitId) => {
      if (unitId === pinned) return;
      pinned = unitId;
      // Бүлгийн бүрэлдэхүүн өөрчлөгдөнө — дэлгэсэн бүлэг хуучирна.
      closeSpider();
      if (frame) cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
      flush();
    },
    detach: () => {
      unsubscribe();
      if (frame) cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
      detachImages();
      detachRings();
      hideTooltip();
      for (const id of clickable) {
        map.off('click', id, onUnitClick);
        map.off('mousemove', id, onUnitHover);
        map.off('mouseleave', id, hideTooltip);
      }
      map.off('click', CLUSTER_LAYER, onClusterClick);
      map.off('click', onMapClick);
      map.off('zoomstart', closeSpider);
      for (const id of [...clickable, CLUSTER_LAYER]) {
        map.off('mouseenter', id, pointer);
        map.off('mouseleave', id, unpointer);
      }
    },
  };
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`);
}
