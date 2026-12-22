// Дагах горим: сонгосон машины байрлал өөрчлөгдөх бүрд газрын зургийг тэр рүү зөөнө. Хэрэглэгч зургийг чирвэл
// зогсоно (зураг булаацалдахгүй); томруулах, жижигрүүлэхэд үргэлжилнэ.
import type { Map as MlMap } from 'maplibre-gl';
import type { UnitsStore } from './units-store';

const MIN_ZOOM = 14;
/** app.css-ийн утасны хязгаар: самбар дэлгэцийн дээд хэсгийг эзэлдэг. */
const NARROW_PX = 640;

export function followUnit(
  map: Pick<MlMap, 'easeTo' | 'getZoom' | 'getContainer' | 'on' | 'off'>,
  store: UnitsStore,
  unitId: string,
  onStop: () => void,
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
    // Утсан дээр машиныг самбарын доор, харагдах хэсэгт байрлуулна.
    const { clientWidth: w, clientHeight: h } = map.getContainer();
    const offset: [number, number] = w <= NARROW_PX ? [0, Math.round(h * 0.22)] : [0, 0];
    map.easeTo({ center: [p.lon, p.lat], duration: 600, offset, ...zoom });
  };
  const unsubscribe = store.subscribe(go);
  map.on('dragstart', onStop);
  go();
  return () => {
    unsubscribe();
    map.off('dragstart', onStop);
  };
}
