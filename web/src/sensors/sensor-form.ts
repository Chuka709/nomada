// Мэдрэгчийн маягт: бичсэн утгыг шалгаж API-ийн хэлбэрт оруулна. React-гүй.
import { t as tr } from '@/i18n/t';
import { localParts, zonedIso } from '@/orders/order-time';
import {
  type Calibration,
  MAX_POINTS,
  type Sensor,
  type SensorInput,
  type SensorKind,
  type Suggestion,
} from './sensor-api';

export interface PointRow {
  x: string;
  y: string;
}
export interface PeriodForm {
  date: string;
  time: string;
  min: string;
  max: string;
  rows: PointRow[];
}
export interface SensorForm {
  name: string;
  kind: SensorKind;
  unit: string;
  sources: { param: string; factor: string }[];
  only_ignition_on: boolean;
  show: boolean;
  /** Эхнийх нь огноогүй. */
  periods: PeriodForm[];
}

export const emptyPeriod = (): PeriodForm => ({ date: '', time: '00:00', min: '', max: '', rows: [] });
export const EMPTY: SensorForm = {
  name: '',
  kind: 'custom',
  unit: '',
  sources: [{ param: '', factor: '1' }],
  only_ignition_on: false,
  show: true,
  periods: [emptyPeriod()],
};
/** Хөвөгч таслалын сүүлгүй: 1/3600000 → 2.777777778e-7. */
export const show = (v: number | null): string => (v === null ? '' : String(Number(v.toPrecision(10))));

export const fromSensor = (s: Sensor, tz: string): SensorForm => ({
  name: s.name,
  kind: s.kind,
  unit: s.unit,
  sources: s.sources.map((x) => ({ param: x.param, factor: show(x.factor) })),
  only_ignition_on: s.only_ignition_on,
  show: s.show,
  periods: s.calibrations.map((c) => ({
    ...emptyPeriod(),
    ...(c.valid_from ? localParts(c.valid_from, tz) : {}),
    min: show(c.valid_min),
    max: show(c.valid_max),
    rows: c.table.map((p) => ({ x: show(p.x), y: show(p.y) })),
  })),
});
export const fromSuggestion = (s: Suggestion): SensorForm => ({
  ...EMPTY,
  name: s.name,
  kind: s.kind,
  unit: s.unit,
  sources: s.sources.map((x) => ({ param: x.param, factor: show(x.factor) })),
  periods: [emptyPeriod()],
});

/** «1 024,5», «1024.5», «1e-3»; тоо биш бол null. */
export function toNumber(text: string): number | null {
  const t = text
    .replace(/[\s\u00a0]/g, '')
    .replace(',', '.')
    .replace('−', '-');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) && Math.abs(v) <= 1e12 ? v : null;
}

/** Excel, CSV-ээс хуулсан хоёр багана. Тоо биш мөр (толгой, хоосон) алгасагдана. */
export function pastedRows(text: string): PointRow[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const cells = /[\t;]/.test(line) ? line.split(/[\t;]/) : line.trim().split(/ {2,}|, | |,(?=[^,]*$)/);
    const [x = '', y = ''] = cells.map((c) => c.trim()).filter(Boolean);
    const [a, b] = [toNumber(x), toNumber(y)];
    return a === null || b === null ? [] : [{ x: show(a), y: show(b) }];
  });
}

export interface PeriodErrors {
  date?: string;
  range?: string;
  table?: string;
}
export interface Errors {
  name?: string;
  sources?: string;
  periods: PeriodErrors[];
}
export type Checked = { ok: true; body: SensorInput; errors: Errors } | { ok: false; body: null; errors: Errors };

const NOT_NUMBER = tr('Тоо бичнэ үү');
function checkPeriod(p: PeriodForm, i: number, prev: string | null, tz: string): { cal: Calibration; e: PeriodErrors } {
  const e: PeriodErrors = {};
  let from: string | null = null;
  if (i > 0) {
    if (!p.date) e.date = tr('Огноо сонгоно уу');
    else {
      from = zonedIso(p.date, p.time || '00:00', tz);
      if (prev && Date.parse(prev) >= Date.parse(from)) e.date = tr('Өмнөх үеэс хойш байх ёстой');
    }
  }
  const bound = (text: string): number | null => {
    const v = text.trim() ? toNumber(text) : null;
    if (text.trim() && v === null) e.range = NOT_NUMBER;
    return v;
  };
  const [min, max] = [bound(p.min), bound(p.max)];
  if (min !== null && max !== null && min >= max) e.range = tr('Бага утга нь их утгаас бага байна');

  const filled = p.rows.filter((r) => r.x.trim() || r.y.trim());
  const table = filled.map((r) => ({ x: toNumber(r.x) ?? NaN, y: toNumber(r.y) ?? NaN })).sort((a, b) => a.x - b.x);
  const steps = table.slice(1).map((q, k) => ({ dx: q.x - (table[k]?.x ?? 0), dy: q.y - (table[k]?.y ?? 0) }));
  if (table.some((q) => Number.isNaN(q.x) || Number.isNaN(q.y))) e.table = tr('Мөр бүрд хоёр тоо бичнэ үү');
  else if (table.length === 1) e.table = tr('Дор хаяж 2 цэг хэрэгтэй');
  else if (table.length > MAX_POINTS) e.table = tr('{0} цэгээс ихгүй', String(MAX_POINTS));
  else if (steps.some((s) => s.dx === 0)) e.table = tr('Мэдрэгчийн ижил утга хоёр мөрөнд байна');
  else if (steps.some((s) => s.dy > 0) && steps.some((s) => s.dy < 0))
    e.table = tr('Бодит утга нэг чиглэлд л өөрчлөгдөнө. Буцаж өссөн эсвэл буурсан мөрийг шалгана уу');
  return { cal: { valid_from: from, valid_min: min, valid_max: max, table }, e };
}

export function check(f: SensorForm, tz: string): Checked {
  const errors: Errors = { periods: [] };
  const name = f.name.trim();
  if (!name) errors.name = tr('Нэр бичнэ үү');
  const sources = f.sources
    .filter((s, i) => i === 0 || s.param.trim())
    .map((s) => ({ param: s.param.trim(), factor: toNumber(s.factor) ?? 0 }));
  if (!sources[0]?.param) errors.sources = tr('Параметр сонгоно уу');
  else if (sources.some((s) => s.factor === 0)) errors.sources = tr('Үржүүлэгч 0-ээс ялгаатай тоо байна');
  else if (new Set(sources.map((s) => s.param)).size < sources.length)
    errors.sources = tr('Нэг параметр хоёр удаа орсон');
  const calibrations: Calibration[] = [];
  f.periods.forEach((p, i) => {
    const { cal, e } = checkPeriod(p, i, calibrations.at(-1)?.valid_from ?? null, tz);
    calibrations.push(cal);
    errors.periods.push(e);
  });
  const bad = Boolean(errors.name ?? errors.sources) || errors.periods.some((e) => Object.keys(e).length > 0);
  if (bad) return { ok: false, body: null, errors };
  return {
    ok: true,
    errors,
    body: {
      name,
      kind: f.kind,
      unit: f.unit.trim(),
      sources,
      only_ignition_on: f.only_ignition_on,
      calibrations,
      show: f.show,
    },
  };
}

const digits = (max: number): number => (max >= 1000 ? 0 : max >= 100 ? 1 : 2);
/** Дэлгэцийн утга: «27.96 В», «Тийм». */
export function valueText(v: number, s: { kind: SensorKind; unit: string }): string {
  if (s.kind === 'digital') return v === 0 ? tr('Үгүй') : tr('Тийм');
  const text = String(Number(v.toFixed(Math.abs(v) < 0.01 ? 6 : digits(Math.abs(v)))));
  const [int = '', frac] = text.replace('-', '−').split('.');
  return `${int.replace(/\B(?=(\d{3})+$)/g, '\u00a0')}${frac ? `.${frac}` : ''}${s.unit ? ` ${s.unit}` : ''}`;
}
