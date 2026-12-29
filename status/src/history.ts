import { type Component, IDS, type Result, type State, type Work } from './checks.ts';

export const DAY_MS = 86_400_000;
export const KEEP_DAYS = 90;
/** Нэг удаагийн тасалдлыг саатал гэхгүй: дараалсан хоёр шалгалт. */
const CONFIRM = 2;

/** Секундээр: хэвийн, удааширсан, ажиллаагүй. */
export type Day = [ok: number, slow: number, down: number];
export interface Outage {
  component: Component;
  state: 'slow' | 'down';
  from: number;
  to: number | null;
}
export interface History {
  version: 1;
  lastAt: number | null;
  states: Partial<Record<Component, State>>;
  /** Батлагдаагүй тасалдал: эхэлсэн цаг, хэдэн шалгалт, өдөрт «хэвийн» гэж тоолсон секунд. */
  pending: Partial<Record<Component, { from: number; checks: number }>>;
  days: Partial<Record<Component, Record<string, Day>>>;
  outages: Outage[];
  maintenance: Work[];
}
export const emptyHistory = (): History => ({
  version: 1,
  lastAt: null,
  states: {},
  pending: {},
  days: {},
  outages: [],
  maintenance: [],
});

const DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ulaanbaatar', year: 'numeric', month: '2-digit', day: '2-digit' });
/** Улаанбаатарын өдөр: `2026-12-30`. */
export const dayKey = (at: number): string => DATE.format(at);

/** Нэг шалгалтын дүнг түүхэнд нэмнэ. `intervalS` — шалгалт хоорондын хугацаа. */
export function record(h: History, r: Result, now: number, intervalS: number): void {
  // Өөрөө зогссон хугацаанд юу болсныг мэдэхгүй: нээлттэй саатлыг хамгийн сүүлд харсан үеэр хаана.
  if (h.lastAt !== null && now - h.lastAt > intervalS * 5_000) {
    for (const o of h.outages) o.to ??= h.lastAt;
    h.pending = {};
    h.states = {};
  }
  const today = dayKey(now);
  const states: History['states'] = {};
  for (const id of IDS) {
    const seen = r.states[id];
    if (!seen) continue;
    const open = h.outages.find((o) => o.component === id && o.to === null);
    const days = (h.days[id] ??= {});
    const day = (days[today] ??= [0, 0, 0]);
    if (seen === 'unknown') {
      // Мэдэхгүй хугацааг аль алинд нь тоолохгүй; эхэлсэн саатал үргэлжилнэ.
      states[id] = 'unknown';
      continue;
    }
    if (seen === 'ok') {
      Reflect.deleteProperty(h.pending, id);
      if (open) open.to = now;
      day[0] += intervalS;
      states[id] = 'ok';
      continue;
    }
    if (open) {
      if (seen === 'down') open.state = 'down';
      day[seen === 'down' ? 2 : 1] += intervalS;
      states[id] = seen;
      continue;
    }
    const p = (h.pending[id] ??= { from: now, checks: 0 });
    p.checks += 1;
    if (p.checks < CONFIRM) {
      day[0] += intervalS;
      states[id] = 'ok';
      continue;
    }
    // Баталгаажлаа: хүлээж байхдаа «хэвийн» гэж тоолсныг засна.
    const waited = Math.min((CONFIRM - 1) * intervalS, day[0]);
    day[0] -= waited;
    day[seen === 'down' ? 2 : 1] += waited + intervalS;
    h.outages.push({ component: id, state: seen, from: p.from, to: null });
    Reflect.deleteProperty(h.pending, id);
    states[id] = seen;
  }
  h.states = states;
  h.lastAt = now;
  if (r.maintenance) h.maintenance = r.maintenance;
  h.maintenance = h.maintenance.filter((m) => m.until > now);

  const oldest = dayKey(now - (KEEP_DAYS - 1) * DAY_MS);
  for (const days of Object.values(h.days)) for (const d of Object.keys(days)) if (d < oldest) Reflect.deleteProperty(days, d);
  h.outages = h.outages.filter((o) => o.to === null || o.to > now - KEEP_DAYS * DAY_MS);
}

/** Ажилласан хувь: удааширсан ч ажилласанд тооцно. Өгөгдөлгүй бол `null`. */
export function uptime(days: Record<string, Day> | undefined): number | null {
  let up = 0;
  let down = 0;
  for (const d of Object.values(days ?? {})) {
    up += d[0] + d[1];
    down += d[2];
  }
  return up + down === 0 ? null : (up / (up + down)) * 100;
}
