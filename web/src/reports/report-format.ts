import { t } from '@/i18n/t';
import { addDays, dateTime, tenantZone } from '@/ui/zone';
import { distance, speedUnit, toKmh } from '@/ui/units';
import type { Cell, Column, ReportRun } from './reports-api';

const pad = (n: number): string => String(n).padStart(2, '0');
/** `2026-12-14 08:00:05` — байгууллагын цагаар (файлтай ижил). */
export { dateTime };
/** `12:05:30`; 24 цагаас их ч цагаар. */
export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  return `${String(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
/** 1234567.8 → `1 234 567.8`. */
export function number(v: number, digits: number): string {
  const [int = '', frac] = Math.abs(v).toFixed(digits).split('.');
  const grouped = int.replace(/\B(?=(\d{3})+$)/g, '\u00a0');
  return `${v < 0 ? '−' : ''}${grouped}${frac === undefined ? '' : `.${frac}`}`;
}

/** Мэдрэгчийн утга: шаардлагатай орон л, «28.3», «162 204.12». */
export const sensorValue = (v: number): string =>
  number(v, (String(Number(v.toFixed(Math.abs(v) < 0.01 ? 6 : 2))).split('.')[1] ?? '').length);

export const isNumeric = (type: string): boolean => ['duration', 'km', 'speed', 'int', 'value'].includes(type);
/** Танигдаагүй төрөл (шинэ хувилбарын тайлан) текстээр гарна. */
export function cellText(v: Cell, col: Column, tz: string): string {
  if (v === null) return '–';
  if (typeof v === 'string') return v;
  if (col.type === 'time') return dateTime(v, tz);
  if (col.type === 'duration') return duration(v);
  if (col.type === 'km') return number(v, 2);
  if (col.type === 'speed') return number(v, 1);
  if (col.type === 'int') return number(v, 0);
  if (col.type === 'value') return sensorValue(v);
  return String(v);
}

// i18n-raw: API захиалгад монголоор хадгалдаг тогтмол нэр.
const ALL_UNITS = 'Бүх машин';
/** Тайлангийн хамрах хүрээ: машин, бүлгийн нэр эсвэл «Бүх машин». */
export const scopeText = (label: string): string => (label === ALL_UNITS ? t('Бүх машин') : label);

export type Preset = 'today' | 'yesterday' | 'week' | 'month' | 'last_month' | 'custom';
export const PRESETS: { key: Preset; label: string }[] = [
  { key: 'yesterday', label: t('Өчигдөр') },
  { key: 'today', label: t('Өнөөдөр') },
  { key: 'week', label: t('Сүүлийн 7 хоног') },
  { key: 'month', label: t('Энэ сар') },
  { key: 'last_month', label: t('Өнгөрсөн сар') },
  { key: 'custom', label: t('Өөр хугацаа') },
];
/** Хоёр өдөр хоёулаа орно. Байгууллагын өдрөөр: серверт тайлан мөн түүгээр хуваагдана. */
export function presetDates(p: Exclude<Preset, 'custom'>, now: Date, tz = tenantZone()): { from: string; to: string } {
  const today = dateTime(now.getTime(), tz).slice(0, 10);
  const first = `${today.slice(0, 7)}-01`;
  if (p === 'today') return { from: today, to: today };
  if (p === 'yesterday') return { from: addDays(today, -1), to: addDays(today, -1) };
  if (p === 'week') return { from: addDays(today, -6), to: today };
  if (p === 'month') return { from: first, to: today };
  const last = addDays(first, -1);
  return { from: `${last.slice(0, 7)}-01`, to: last };
}
export const MAX_DAYS = 93;
export function dateError(from: string, to: string): string | null {
  const [a, b] = [Date.parse(`${from}T00:00:00Z`), Date.parse(`${to}T00:00:00Z`)];
  if (Number.isNaN(a) || Number.isNaN(b)) return t('Эхлэх, дуусах өдрөө сонгоно уу');
  if (b < a) return t('Дуусах өдөр эхлэх өдрөөс өмнө байна');
  if ((b - a) / 86_400_000 >= MAX_DAYS) return t('Нэг тайлан {0} хоногоос урт байж болохгүй', String(MAX_DAYS));
  return null;
}
/** Тэнхлэгийн «цэвэр» алхам (1, 2, 5 × 10ⁿ) ба дээд утга. */
export function axisScale(max: number, whole: boolean): { step: number; top: number } {
  const rough = Math.max(max, whole ? 1 : 0.01) / 4;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const raw = ([1, 2, 5, 10].find((m) => m * pow >= rough) ?? 10) * pow;
  const step = whole ? Math.max(1, Math.round(raw)) : raw;
  return { step, top: Math.max(step, Math.ceil(max / step - 1e-9) * step) };
}
/** Хүснэгтийн `lat, lon` текст → `[lon, lat]`. */
export function pointOf(v: Cell): [number, number] | null {
  const m = typeof v === 'string' ? /^(-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?)$/.exec(v) : null;
  return m ? [Number(m[2]), Number(m[1])] : null;
}
/** Серверийн хязгаартай ижил: 5–200, бүхэл. */
export const limitError = (v: string): string | null =>
  /^\d{1,3}$/.test(v.trim()) && toKmh(Number(v)) >= 5 && toKmh(Number(v)) <= 200
    ? null
    : t(
        'Хурдны хязгаар {0}–{1} {2} байна',
        String(Math.round(distance(5))),
        String(Math.round(distance(200))),
        speedUnit(),
      );
export const period = (r: Pick<ReportRun, 'from_date' | 'to_date'>): string =>
  r.from_date === r.to_date ? r.from_date : `${r.from_date} – ${r.to_date}`;

export const isOpen = (r: ReportRun): boolean => r.status === 'queued' || r.status === 'running';
export function statusText(r: ReportRun): string {
  if (r.status === 'queued') return t('Дараалалд');
  if (r.status === 'running') return t('{0}/{1} машин', String(r.units_done), String(r.units_total));
  if (r.status === 'failed') return t('Гарсангүй');
  if (r.status === 'cancelled') return t('Цуцалсан');
  return t('Бэлэн');
}
const ERRORS: Record<string, string> = {
  no_access: t('Сонгосон машинуудыг харах эрх танд үлдээгүй байна.'),
  timeout: t('Тооцоо хэт удлаа. Хугацаа эсвэл машины тоог багасгаад дахин гаргана уу.'),
  too_many_rows: t('Тайлан хэт том болно. Хугацаа, машины тоо эсвэл хүснэгтээ цөөлнө үү.'),
  too_many_points: t('Нэг машины мэдээлэл хэт олон байна. Хугацааг богиносгоно уу.'),
  unavailable: t('Мэдээллийн сан түр ажиллахгүй байна. Хэсэг хугацааны дараа дахин гаргана уу.'),
};
export const errorText = (code: string | null): string =>
  ERRORS[code ?? ''] ?? t('Системийн алдаа гарлаа. Дахин гаргаад болохгүй бол тусламж аваарай.');

const decimal = (v: string): number =>
  /^\d+([.,]\d+)?$/.test(v.trim()) ? Number(v.trim().replace(',', '.')) : Number.NaN;
/** Сул зогсолтын норм, үнэ. Хоосон бол тооцохгүй; үнэ нормгүйгээр утгагүй. Хязгаар нь серверийнхтэй ижил. */
export function idleFuelOf(
  lph: string,
  price: string,
): { value: { idle_fuel_lph?: number; fuel_price?: number } } | { error: string } {
  const [noLph, noPrice] = [lph.trim() === '', price.trim() === ''];
  if (noLph) return noPrice ? { value: {} } : { error: t('Цагт зарцуулах литрээ оруулна уу') };
  const [l, p] = [decimal(lph), decimal(price)];
  if (!(l >= 0.1 && l <= 100)) return { error: t('Цагт зарцуулах түлш 0.1–100 литр байна') };
  if (noPrice) return { value: { idle_fuel_lph: l } };
  if (!(p >= 1 && p <= 1_000_000)) return { error: t('Литрийн үнэ 1–1 000 000 төгрөг байна') };
  return { value: { idle_fuel_lph: l, fuel_price: p } };
}
