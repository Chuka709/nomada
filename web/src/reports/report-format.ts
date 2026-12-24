import type { Cell, Column, ReportRun } from './reports-api';

const pad = (n: number): string => String(n).padStart(2, '0');
const formats = new Map<string, Intl.DateTimeFormat>();
function zoned(tz: string): Intl.DateTimeFormat {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formats.set(tz, f);
  }
  return f;
}
/** `2026-12-14 08:00:05` — байгууллагын цагаар (файлтай ижил). */
export function dateTime(ms: number, tz: string): string {
  const p: Record<string, string> = {};
  for (const x of zoned(tz).formatToParts(ms)) p[x.type] = x.value;
  return `${p.year ?? ''}-${p.month ?? ''}-${p.day ?? ''} ${p.hour ?? ''}:${p.minute ?? ''}:${p.second ?? ''}`;
}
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

export type Preset = 'today' | 'yesterday' | 'week' | 'month' | 'last_month' | 'custom';
export const PRESETS: { key: Preset; label: string }[] = [
  { key: 'yesterday', label: 'Өчигдөр' },
  { key: 'today', label: 'Өнөөдөр' },
  { key: 'week', label: 'Сүүлийн 7 хоног' },
  { key: 'month', label: 'Энэ сар' },
  { key: 'last_month', label: 'Өнгөрсөн сар' },
  { key: 'custom', label: 'Өөр хугацаа' },
];
const iso = (d: Date): string => `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Хоёр өдөр хоёулаа орно. */
export function presetDates(p: Exclude<Preset, 'custom'>, now: Date): { from: string; to: string } {
  const day = (offset: number): Date => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  if (p === 'today') return { from: iso(now), to: iso(now) };
  if (p === 'yesterday') return { from: iso(day(-1)), to: iso(day(-1)) };
  if (p === 'week') return { from: iso(day(-6)), to: iso(now) };
  if (p === 'month')
    return {
      from: iso(new Date(now.getFullYear(), now.getMonth(), 1)),
      to: iso(now),
    };
  return {
    from: iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
    to: iso(new Date(now.getFullYear(), now.getMonth(), 0)),
  };
}
export const MAX_DAYS = 93;
export function dateError(from: string, to: string): string | null {
  const [a, b] = [Date.parse(`${from}T00:00:00Z`), Date.parse(`${to}T00:00:00Z`)];
  if (Number.isNaN(a) || Number.isNaN(b)) return 'Эхлэх, дуусах өдрөө сонгоно уу';
  if (b < a) return 'Дуусах өдөр эхлэх өдрөөс өмнө байна';
  if ((b - a) / 86_400_000 >= MAX_DAYS) return `Нэг тайлан ${String(MAX_DAYS)} хоногоос урт байж болохгүй`;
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
  /^\d{1,3}$/.test(v.trim()) && Number(v) >= 5 && Number(v) <= 200 ? null : 'Хурдны хязгаар 5–200 км/ц байна';
export const period = (r: Pick<ReportRun, 'from_date' | 'to_date'>): string =>
  r.from_date === r.to_date ? r.from_date : `${r.from_date} – ${r.to_date}`;

export const isOpen = (r: ReportRun): boolean => r.status === 'queued' || r.status === 'running';
export function statusText(r: ReportRun): string {
  if (r.status === 'queued') return 'Дараалалд';
  if (r.status === 'running') return `${String(r.units_done)}/${String(r.units_total)} машин`;
  if (r.status === 'failed') return 'Гарсангүй';
  if (r.status === 'cancelled') return 'Цуцалсан';
  return 'Бэлэн';
}
const ERRORS: Record<string, string> = {
  no_access: 'Сонгосон машинуудыг харах эрх танд үлдээгүй байна.',
  timeout: 'Тооцоо хэт удлаа. Хугацаа эсвэл машины тоог багасгаад дахин гаргана уу.',
  too_many_rows: 'Тайлан хэт том болно. Хугацаа, машины тоо эсвэл хүснэгтээ цөөлнө үү.',
  too_many_points: 'Нэг машины мэдээлэл хэт олон байна. Хугацааг богиносгоно уу.',
  unavailable: 'Мэдээллийн сан түр ажиллахгүй байна. Хэсэг хугацааны дараа дахин гаргана уу.',
};
export const errorText = (code: string | null): string =>
  ERRORS[code ?? ''] ?? 'Системийн алдаа гарлаа. Дахин гаргаад болохгүй бол тусламж аваарай.';
