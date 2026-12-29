// Дагах горим: сонгосон машины байрлал өөрчлөгдөх бүрд газрын зургийг тэр рүү зөөнө. Хэрэглэгч зургийг чирвэл
// зогсоно (зураг булаацалдахгүй); томруулах, жижигрүүлэхэд үргэлжилнэ.
import type { Map as MlMap } from 'maplibre-gl';
import type { UnitsStore } from './units-store';

const MIN_ZOOM = 14;
/** app.css-ийн утасны хязгаар (дэлгэцийн өргөн): самбар дэлгэцийн дээд хэсгийг эзэлдэг. */
const NARROW_PX = 640;
/** `.unit-panel`-ийн баруун зай + өргөн. */
const PANEL_PX = 56 + 360;

/** Машиныг самбарт халхлагдаагүй хэсгийн голд байрлуулах офсет: утсан дээр доор нь, бусад үед зүүн талд нь. */
export function mapOffset(map: Pick<MlMap, 'getContainer'>): [number, number] {
  const { clientWidth: w, clientHeight: h } = map.getContainer();
  return window.innerWidth <= NARROW_PX ? [0, Math.round(h * 0.22)] : [-Math.round(Math.min(PANEL_PX, w) / 2), 0];
}

export function followUnit(
  map: Pick<MlMap, 'easeTo' | 'getZoom' | 'getContainer' | 'on' | 'off'>,
  store: UnitsStore,
  unitId: string,
  onStop: () => void,
  /** Самбарт халхлагдаагүй хэсгийн төв рүү. */
  offset: (map: Pick<MlMap, 'getContainer'>) => [number, number] = mapOffset,
): () => void {
  let last = '';
  const go = (): void => {
    const p = store.getState().units.get(unitId)?.position;
    if (!p) return;
    const key = `${String(p.lon)},${String(p.lat)}`;
    if (key === last) return;
    // Эхний удаа машин танигдах хүртэл ойртуулна, дараа нь хэрэглэгчийн zoom хэвээр.
    const zoom = last === '' ? { zoom: Math.max(map.getZoom(), MIN_ZOOM) } : {};
    last = key;
    map.easeTo({ center: [p.lon, p.lat], duration: 600, offset: offset(map), ...zoom });
  };
  const unsubscribe = store.subscribe(go);
  map.on('dragstart', onStop);
  go();
  return () => {
    unsubscribe();
    map.off('dragstart', onStop);
  };
}
