// Машины давхарга: circle layer (HTML marker биш — docs/15), store өөрчлөгдөхөд кадр тутамд нэг л удаа setData.
import type { GeoJSONSource, Map as MlMap, MapLayerMouseEvent } from 'maplibre-gl';
import { toFeatureCollection, type UnitsStore } from './units-store';

export const UNITS_SOURCE = 'units';
export const UNITS_LAYER = 'units-circle';

const STATUS_COLOR = ['match', ['get', 'status'], 'moving', '#16a34a', 'stopped', '#2563eb', '#9ca3af'] as const;
const STATUS_LABEL: Record<string, string> = { moving: 'Явж байна', stopped: 'Зогссон', offline: 'Холбогдоогүй' };

/** Давхаргыг нэмж, store-ийг сонсоно. Буцаах функц нь сонсохоо больж давхаргыг авна. `onSelect` — машин дээр дарахад. */
export function attachUnitsLayer(
  map: MlMap,
  store: UnitsStore,
  popup: (html: string, at: [number, number]) => void,
  onSelect?: (unitId: string) => void,
): () => void {
  map.addSource(UNITS_SOURCE, { type: 'geojson', data: toFeatureCollection(store.getState().units) });
  map.addLayer({
    id: UNITS_LAYER,
    type: 'circle',
    source: UNITS_SOURCE,
    paint: {
      'circle-color': STATUS_COLOR as unknown as string,
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 4, 10, 7, 14, 9],
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 1.5,
    },
  });

  // Олон шинэчлэл нэг кадрт ирвэл setData нэг л удаа (docs/15).
  let frame = 0;
  const unsubscribe = store.subscribe(() => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      void map.getSource<GeoJSONSource>(UNITS_SOURCE)?.setData(toFeatureCollection(store.getState().units));
    });
  });

  const onClick = (e: MapLayerMouseEvent): void => {
    const f = e.features?.[0];
    if (!f || f.geometry.type !== 'Point') return;
    const p = f.properties as { id?: string; status?: string; speed?: number; time?: string };
    const [lon, lat] = f.geometry.coordinates as [number, number];
    popup(
      `<strong>${escapeHtml(p.id ?? '')}</strong><br>${escapeHtml(STATUS_LABEL[p.status ?? ''] ?? '')}` +
        // Холбогдоогүй машины сүүлийн хурд одоогийнх биш — харуулахгүй.
        (p.status === 'offline' ? '' : ` · ${String(p.speed ?? 0)} км/ц`) +
        `<br><small>${escapeHtml(formatTime(p.time))}</small>`,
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
  map.on('click', UNITS_LAYER, onClick);
  map.on('mouseenter', UNITS_LAYER, pointer);
  map.on('mouseleave', UNITS_LAYER, unpointer);

  return () => {
    unsubscribe();
    if (frame) cancelAnimationFrame(frame);
    map.off('click', UNITS_LAYER, onClick);
    map.off('mouseenter', UNITS_LAYER, pointer);
    map.off('mouseleave', UNITS_LAYER, unpointer);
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
