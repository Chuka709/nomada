// Засвар үйлчилгээ (M06, ADR-0053, `/v1/maintenance`): төлөв, явцын үг, маягтын шалгалт.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';
import { localeTag } from '@/i18n/t';
import { distance, distanceText, fromKmh, toKmh } from '@/ui/units';

export const MaintenancePlan = z.object({
  id: z.string(),
  unit: z.object({
    id: z.string(),
    name: z.string(),
    plate_number: z.string().nullable(),
    type: z.string(),
    icon: z.string().nullable(),
    color: z.string().nullable(),
  }),
  name: z.string(),
  every_km: z.number().nullable(),
  every_hours: z.number().nullable(),
  every_months: z.number().nullable(),
  done_on: z.string(),
  extra_km: z.number(),
  extra_hours: z.number(),
  note: z.string().nullable(),
  state: z.enum(['ok', 'soon', 'overdue']),
  used_km: z.number().nullable(),
  used_hours: z.number().nullable(),
  unknown_days: z.number(),
  due_on: z.string().nullable(),
  days_left: z.number().nullable(),
  pending: z.boolean(),
});
export type MaintenancePlan = z.infer<typeof MaintenancePlan>;
export type State = MaintenancePlan['state'];
const Page = z.object({ data: z.array(MaintenancePlan), next_cursor: z.string().nullable() });
const Summary = z.object({ overdue: z.number(), soon: z.number() });
export type Summary = z.infer<typeof Summary>;
const Created = z.object({ created: z.number(), skipped: z.number() });
const MaintenanceRecord = z.object({
  id: z.string(),
  name: z.string(),
  done_on: z.string(),
  used_km: z.number().nullable(),
  used_hours: z.number().nullable(),
  cost: z.number().nullable(),
  note: z.string().nullable(),
});
export type MaintenanceRecord = z.infer<typeof MaintenanceRecord>;
const Records = z.object({ data: z.array(MaintenanceRecord), next_cursor: z.string().nullable() });

export interface Filter {
  unit?: string;
  state?: State | '';
  q?: string;
}
export async function listMaintenance(
  f: Filter,
  after: string | null = null,
  limit = 50,
  fetchFn: typeof fetch = fetch,
) {
  const q = new URLSearchParams({ limit: String(limit) });
  if (f.unit) q.set('unit_id', f.unit);
  if (f.state) q.set('state', f.state);
  if (f.q?.trim()) q.set('q', f.q.trim());
  if (after) q.set('after', after);
  return parse(Page, await call(`maintenance?${q.toString()}`, {}, fetchFn));
}
export const getSummary = async (fetchFn: typeof fetch = fetch): Promise<Summary> =>
  parse(Summary, await call('maintenance/summary', {}, fetchFn));
const path = (id: string): string => `maintenance/${encodeURIComponent(id)}`;
export const createPlans = async (units: readonly string[], b: Payload, fetchFn: typeof fetch = fetch) =>
  parse(Created, await call('maintenance', json('POST', { ...b, unit_ids: units }), fetchFn));
export async function updatePlan(id: string, b: Payload, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(path(id), json('PATCH', b), fetchFn);
}
export async function deletePlan(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(path(id), { method: 'DELETE' }, fetchFn);
}
export async function completePlan(
  id: string,
  b: { done_on: string; cost: number | null; note: string | null },
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  await call(`${path(id)}/done`, json('POST', b), fetchFn);
}
export async function listRecords(unit: string, after: string | null = null, fetchFn: typeof fetch = fetch) {
  const q = new URLSearchParams({ unit_id: unit, limit: '20' });
  if (after) q.set('after', after);
  return parse(Records, await call(`maintenance-records?${q.toString()}`, {}, fetchFn));
}
export async function deleteRecord(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`maintenance-records/${encodeURIComponent(id)}`, { method: 'DELETE' }, fetchFn);
}

const count = (n: number): string => n.toLocaleString(localeTag());
export const kmText = (km: number): string => distanceText(km, 0);
export const hoursText = (h: number): string => t('{0} мото цаг', count(h));
const months = (n: number): string => (n % 12 === 0 ? t('{0} жил', n / 12) : t('{0} сар', n));
/** «10 000 км эсвэл 6 сар». */
export const intervalText = (p: Pick<MaintenancePlan, 'every_km' | 'every_hours' | 'every_months'>): string =>
  [
    p.every_km === null ? null : kmText(p.every_km),
    p.every_hours === null ? null : hoursText(p.every_hours),
    p.every_months === null ? null : months(p.every_months),
  ]
    .filter((x) => x !== null)
    .join(t(' эсвэл '));

export const STATE_LABEL: Record<State, string> = {
  overdue: t('Хугацаа өнгөрсөн#засвар'),
  soon: t('Дөхсөн#засвар'),
  ok: t('Хэвийн#засвар'),
};
export const stateTone = (s: State): string =>
  s === 'overdue' ? ' inv-tag--overdue' : s === 'soon' ? ' inv-tag--open' : '';

const daysText = (left: number): string =>
  left < 0 ? t('{0} хоног хэтэрсэн', String(-left)) : left === 0 ? t('Өнөөдөр') : t('{0} хоног үлдсэн', String(left));
export interface Measure {
  key: 'km' | 'hours' | 'days';
  text: string;
  /** 0–1; хэтэрсэн ч 1. */
  part: number;
}
const DAY_MS = 86_400_000;
/** Давтамж бүрийн явц: «8 200 / 10 000 км», «12 хоног үлдсэн». */
export function measures(p: MaintenancePlan): Measure[] {
  const part = (used: number, of: number): number => Math.min(1, Math.max(0, used / of));
  const out: Measure[] = [];
  if (p.every_km !== null && p.used_km !== null) {
    const used = count(Math.floor(distance(p.used_km)));
    out.push({ key: 'km', text: `${used} / ${kmText(p.every_km)}`, part: part(p.used_km, p.every_km) });
  }
  if (p.every_hours !== null && p.used_hours !== null) {
    const text = `${count(p.used_hours)} / ${hoursText(p.every_hours)}`;
    out.push({ key: 'hours', text, part: part(p.used_hours, p.every_hours) });
  }
  if (p.due_on !== null && p.days_left !== null) {
    const total = (Date.parse(p.due_on) - Date.parse(p.done_on)) / DAY_MS;
    const text = `${p.due_on} · ${daysText(p.days_left)}`;
    out.push({ key: 'days', text, part: part(total - p.days_left, total) });
  }
  return out;
}
/** Тоо нь бүрэн биш байх шалтгаан; байхгүй бол null. */
export function caution(p: MaintenancePlan): string | null {
  if (p.pending) return t('Өмнөх өдрүүдийг тооцож байна');
  if (p.every_hours !== null && p.unknown_days > 0)
    return t('{0} өдрийн мото цаг мэдэгдэхгүй: асаалтын мэдрэгч ажиллаагүй', p.unknown_days);
  return null;
}
/** Нэг мөрөнд: хамгийн их дөхсөн давтамж нь. */
export function shortText(p: MaintenancePlan): string {
  const top = measures(p).reduce<Measure | null>((a, b) => (a && a.part >= b.part ? a : b), null);
  return top?.text ?? intervalText(p);
}

export interface Values {
  name: string;
  every_km: string;
  every_hours: string;
  every_months: string;
  done_on: string;
  extra_km: string;
  extra_hours: string;
  note: string;
}
export const emptyValues = (today: string): Values => ({
  name: '',
  every_km: '',
  every_hours: '',
  every_months: '',
  done_on: today,
  extra_km: '',
  extra_hours: '',
  note: '',
});
const field = (n: number | null): string => (n === null || n === 0 ? '' : String(n));
export const fromPlan = (p: MaintenancePlan): Values => ({
  name: p.name,
  every_km: p.every_km === null ? '' : String(fromKmh(p.every_km)),
  every_hours: field(p.every_hours),
  every_months: field(p.every_months),
  done_on: p.done_on,
  extra_km: field(fromKmh(p.extra_km)),
  extra_hours: field(p.extra_hours),
  note: p.note ?? '',
});
export interface Payload {
  name: string;
  every_km: number | null;
  every_hours: number | null;
  every_months: number | null;
  done_on: string;
  extra_km: number;
  extra_hours: number;
  note: string | null;
}
export type Errors = Partial<Record<keyof Values, string>>;
/** Бүхэл тоо: зай, таслалтай («10 000», «10,000») бичсэнийг ойлгоно. Хоосон бол null, буруу бол undefined. */
export function whole(raw: string, min: number, max: number): number | null | undefined {
  const s = raw.replace(/[\s,\u00a0\u202f]/g, '');
  if (s === '') return null;
  const n = /^\d{1,10}$/.test(s) ? Number(s) : Number.NaN;
  return n >= min && n <= max ? n : undefined;
}
export function toPayload(v: Values, today: string): { ok: true; body: Payload } | { ok: false; errors: Errors } {
  const errors: Errors = {};
  const num = (k: keyof Values, min: number, max: number): number | null => {
    const n = whole(v[k], min, max);
    if (n === undefined) errors[k] = t('{0}–{1} хүртэлх бүхэл тоо', String(min), count(max));
    return n ?? null;
  };
  const km = num('every_km', 1, Math.floor(distance(1_000_000)));
  const hours = num('every_hours', 1, 100_000);
  const every = num('every_months', 1, 120);
  const extraKm = num('extra_km', 0, Math.floor(distance(1_000_000)));
  const extraHours = num('extra_hours', 0, 100_000);
  if (!v.name.trim()) errors.name = t('Ямар засвар болохыг бичнэ үү');
  if (!v.done_on) errors.done_on = t('Өдөр сонгоно уу');
  else if (v.done_on > today) errors.done_on = t('Ирээдүйн өдөр байна');
  if (!v.every_km.trim() && !v.every_hours.trim() && !v.every_months.trim())
    errors.every_km = t('Гүйлт, мото цаг, хугацааны аль нэгийг оруулна уу');
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    body: {
      name: v.name.trim(),
      every_km: km === null ? null : toKmh(km),
      every_hours: hours,
      every_months: every,
      done_on: v.done_on,
      extra_km: km === null ? 0 : toKmh(extraKm ?? 0),
      extra_hours: hours === null ? 0 : (extraHours ?? 0),
      note: v.note.trim() || null,
    },
  };
}
