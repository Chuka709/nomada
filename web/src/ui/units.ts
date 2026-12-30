// Хэмжих нэгж (M09, ADR-0035): API км, км/ц, литрээр өгнө; хэрэглэгчийн сонгосноор зөвхөн энд хөрвүүлнэ.
// Утгыг цагийн бүстэй адил cookie-д: хуудасны эхний зурагдалтаас зөв гарна (zone.ts).
import { localeTag, t } from '@/i18n/t';

export const UNITS_COOKIE = 'nomada_units';
export const UNITS_MAX_AGE_SEC = 365 * 86_400;
export const DISTANCE_UNITS = ['km', 'mi'] as const;
export const VOLUME_UNITS = ['l', 'gal'] as const;
export interface Units {
  distance: (typeof DISTANCE_UNITS)[number];
  volume: (typeof VOLUME_UNITS)[number];
}
export const METRIC: Units = { distance: 'km', volume: 'l' };

export const KM_IN_MILE = 1.609344;
/** АНУ-ын галлон. */
const LITRES_IN_GALLON = 3.785411784;
const FEET_IN_METRE = 3.28084;

export const unitsCookie = (u: Units): string => `${u.distance}|${u.volume}`;
/** Гэмтсэн, байхгүй бол метрээр. */
export function parseUnits(raw: string | undefined): Units {
  const [d, v] = (raw ?? '').split('|');
  return { distance: d === 'mi' ? 'mi' : 'km', volume: v === 'gal' ? 'gal' : 'l' };
}
let known: Units | null = null;
export function units(): Units {
  if (known) return known;
  if (typeof document === 'undefined') return METRIC;
  const raw = document.cookie.split('; ').find((c) => c.startsWith(`${UNITS_COOKIE}=`));
  try {
    known = parseUnits(raw && decodeURIComponent(raw.slice(UNITS_COOKIE.length + 1)));
  } catch {
    // Гэмтсэн cookie: `/v1/me` ирэхэд дахин бичигдэнэ.
    return METRIC;
  }
  return known;
}
export function rememberUnits(u: Units): void {
  known = u;
  const secure = window.location.protocol === 'https:' ? '; secure' : '';
  document.cookie = `${UNITS_COOKIE}=${encodeURIComponent(unitsCookie(u))}; path=/; max-age=${String(UNITS_MAX_AGE_SEC)}; samesite=lax${secure}`;
}
/** `/v1/me`-ийнх нээлттэй хуудаснаас өөр (өөр төхөөрөмжөөс сольсон) бол дахин ачаална: нэг дэлгэцэд хоёр нэгж холилдохгүй. */
export function syncUnits(want: Units): void {
  const before = unitsCookie(units());
  rememberUnits(want);
  // Cookie хаалттай хөтөч: дахин ачаалбал төгсгөлгүй давтагдана.
  if (
    before !== unitsCookie(want) &&
    document.cookie.includes(`${UNITS_COOKIE}=${encodeURIComponent(unitsCookie(want))}`)
  )
    window.location.reload();
}

export const inMiles = (): boolean => units().distance === 'mi';
/** Км → сонгосон нэгж; км/ц-д ч мөн. */
export const distance = (km: number): number => (inMiles() ? km / KM_IN_MILE : km);
/** Оруулсан хурд → серверийн бүхэл км/ц. 1 миль/ц нь 1 км/ц-ээс том тул буцааж тоймлоход оруулсан тоо нь гарна. */
export const toKmh = (v: number): number => (inMiles() ? Math.round(v * KM_IN_MILE) : v);
/** Хадгалсан хязгаар → талбарын бүхэл тоо. */
export const fromKmh = (kmh: number): number => (inMiles() ? Math.round(kmh / KM_IN_MILE) : kmh);

export const distanceUnit = (): string => (inMiles() ? t('миль') : t('км'));
export const speedUnit = (): string => (inMiles() ? t('миль/ц') : t('км/ц'));
/** «64 км/ц», «40 миль/ц». */
export const speedText = (kmh: number): string => `${String(Math.round(distance(kmh)))} ${speedUnit()}`;
export const distanceText = (km: number, digits = 1): string =>
  `${distance(km).toLocaleString(localeTag(), { maximumFractionDigits: digits })} ${distanceUnit()}`;
/** Милийн 1/10-аас ойр зай футээр; бусад нь `null`. */
export const feetText = (m: number): string | null =>
  inMiles() && m < KM_IN_MILE * 100 ? t('{0} фут', String(Math.round(m * FEET_IN_METRE))) : null;

// i18n-raw: мэдрэгчийн нэгжийг хэрэглэгч чөлөөт бичвэрээр бичдэг, гурван хэлний ердийн бичлэг.
const KM = ['км', 'km'];
// i18n-raw: дээрхтэй адил.
const KMH = ['км/ц', 'км/ч', 'km/h', 'kmh'];
// i18n-raw: дээрхтэй адил.
const LITRE = ['л', 'l', 'литр', 'liter', 'litre'];
/** Мэдрэгчийн нэгжийг сонгосон руу: «л» → «галлон». Танихгүй бол хэвээр (сервертэй ижил: api/src/common/measures.ts). */
export function localUnit(unit: string): { unit: string; factor: number } {
  const key = unit.trim().toLowerCase().replace(/\.$/, '');
  if (inMiles() && KM.includes(key)) return { unit: t('миль'), factor: 1 / KM_IN_MILE };
  if (inMiles() && KMH.includes(key)) return { unit: t('миль/ц'), factor: 1 / KM_IN_MILE };
  if (units().volume === 'gal' && LITRE.includes(key)) return { unit: t('галлон'), factor: 1 / LITRES_IN_GALLON };
  return { unit, factor: 1 };
}
