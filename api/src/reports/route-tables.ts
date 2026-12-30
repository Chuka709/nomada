// «Маршрутын биелэлт», «Маршрутын цэг» (M07, ADR-0021): төлөвлөсөн ба бодит цаг, зай, хүргэлт.
import { z } from 'zod';
import type { T } from '../i18n/t';
import type { Points } from './segments';

const time = z.iso.datetime({ offset: true }).transform((v) => Date.parse(v));
/** `app.report_routes`-ийн нэг маршрут. */
export const RouteRow = z.object({
  date: z.string(),
  start_at: time,
  /** Гарах цэгтэй: эхний цэг хүртэлх зай төлөвлөгөөнд бий. */
  has_start: z.boolean(),
  started_at: time.nullable(),
  /** Төлөвлөгөө нь маршрутын сүүлийн хувилбарынх. */
  planned: z.boolean(),
  stops: z.array(
    z.object({
      name: z.string().nullable(),
      address: z.string(),
      service_s: z.number(),
      leg_m: z.number().nullable(),
      plan_arrive: time.nullable(),
      arrived: time.nullable(),
      departed: time.nullable(),
      manual: z.boolean(),
      to: time.nullable(),
      orders: z.number(),
      open: z.number(),
      drops: z.number(),
      delivered: z.number(),
      failed: z.number(),
      proofs: z.number(),
    }),
  ),
});
export type RouteRow = z.infer<typeof RouteRow>;
type Stop = RouteRow['stops'][number];
type Cell = string | number | null;

const MINUTE = 60_000;
const minutes = (ms: number): number => Math.round(ms / MINUTE) || 0;
const count = (r: RouteRow, f: (s: Stop) => number | boolean): number => r.stops.reduce((a, s) => a + Number(f(s)), 0);
const max = (list: (number | null)[]): number | null => list.reduce((a, b) => (a === null || (b !== null && b > a) ? b : a), null);
const isLate = (s: Stop): boolean => s.arrived !== null && s.to !== null && s.arrived > s.to;
const onTime = (s: Stop): boolean => s.arrived !== null && s.to !== null && s.arrived <= s.to;

/** `t` нь өсөх: `at`-аас өмнөх (эсвэл яг тэр) сүүлийн цэг; байхгүй бол -1. */
function lastBefore(p: Points, at: number): number {
  let lo = 0;
  let hi = p.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((p.t[mid] ?? 0) <= at) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/**
 * Ижил хэсгийн төлөвлөсөн ба явсан зай. Бүх цэгт очсон, төлөвлөгөөтэй маршрутад л: эс бөгөөс харьцуулах утгагүй.
 * Гарсан цаг нь бүртгэгдээгүй бол хоёуланг нь эхний цэгээс тоолно.
 */
function distances(r: RouteRow, p: Points, cum: Float64Array, from: number, to: number): [plan: number, actual: number] | null {
  const arrived = r.stops.map((s) => s.arrived).filter((t) => t !== null);
  if (!r.planned || r.stops.length === 0 || arrived.length < r.stops.length) return null;
  const first = Math.min(...arrived);
  const last = Math.max(...arrived);
  const fromStart = r.has_start && r.started_at !== null && r.started_at < first;
  const begin = fromStart ? (r.started_at ?? first) : first;
  if (begin < from || last >= to) return null;
  const legs = r.stops.slice(fromStart ? 0 : 1).map((s) => s.leg_m);
  const [i, j] = [Math.max(0, lastBefore(p, begin)), lastBefore(p, last)];
  if (legs.length === 0 || legs.includes(null) || j <= i) return null;
  return [legs.reduce<number>((a, m) => a + (m ?? 0), 0) / 1000, (cum[j] ?? 0) - (cum[i] ?? 0)];
}

export function routeRows(who: readonly Cell[], list: readonly RouteRow[], p: Points, cum: Float64Array, from: number, to: number, t: T): Cell[][] {
  return list.map((r) => {
    const visited = count(r, (s) => s.arrived !== null);
    const all = r.stops.length > 0 && visited === r.stops.length;
    const planEnd = r.planned ? max(r.stops.map((s) => s.plan_arrive)) : null;
    const end = all ? max(r.stops.map((s) => s.arrived)) : null;
    const km = distances(r, p, cum, from, to);
    const open = count(r, (s) => s.open);
    return [
      ...who, r.date, r.start_at, r.started_at, planEnd, end, planEnd === null || end === null ? null : minutes(end - planEnd),
      km && Math.round(km[0] * 100) / 100, km && Math.round(km[1] * 100) / 100,
      r.stops.length, visited, count(r, onTime), count(r, isLate),
      count(r, (s) => s.delivered), count(r, (s) => s.failed), count(r, (s) => s.proofs),
      [r.planned ? null : t('Төлөвлөсөн цаг тооцоологдоогүй'), open > 0 ? t('Дуусаагүй захиалга {0}', open) : null].filter((x) => x !== null).join('. ') || null,
    ];
  });
}

export function routeStopRows(who: readonly Cell[], list: readonly RouteRow[], t: T): Cell[][] {
  return list.flatMap((r) => {
    let seen: number | null = null;
    return r.stops.map((s, i) => {
      // Өмнөх дугаартай цэгээс түрүүлж очсон.
      const early = s.arrived !== null && seen !== null && s.arrived < seen;
      seen = max([seen, s.arrived]);
      const plan = r.planned ? s.plan_arrive : null;
      const result = [
        s.delivered > 0 ? t('Хүргэсэн {0}', s.delivered) : null,
        s.failed > 0 ? t('Амжилтгүй {0}', s.failed) : null,
        s.open > 0 ? t('Дуусаагүй {0}', s.open) : null,
      ].filter((x) => x !== null);
      return [
        ...who, r.date, i + 1, s.name ?? s.address, s.orders, plan, s.arrived,
        plan === null || s.arrived === null ? null : minutes(s.arrived - plan),
        s.to, isLate(s) ? Math.max(1, minutes((s.arrived ?? 0) - (s.to ?? 0))) : null, s.departed,
        s.service_s * 1000, s.arrived === null || s.departed === null ? null : s.departed - s.arrived,
        s.arrived === null ? null : s.manual ? t('Гараар') : 'GPS',
        result.length > 0 ? result.join(', ') : s.drops === 0 && s.arrived !== null ? t('Ачих цэгт очсон') : null,
        s.arrived === null ? t('Очсон нь бүртгэгдээгүй') : early ? t('Дараалал зөрсөн') : null,
      ];
    });
  });
}
