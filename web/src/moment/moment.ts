// «Цаг ухраах» (M01): өнгөрсөн нэг агшин. Гулсуур нь сонгосон өдрийн эхнээс хойших минут, 5 минутын алхамтай.
import { t } from '@/i18n/t';
import { call, GeofencesError } from '@/geofences/geofence-api';
import { addDays, dateTime, zonedMs } from '@/ui/zone';
import { MAX_PAGES, PAGE_LIMIT } from '@/units/load-states';
import type { UnitInfo } from '@/units/unit-info';
import { parseStates, StatePage, statusOf, type UnitState, type UnitStatus } from '@/units/unit-state';

export const STEP_MIN = 5;
const MIN_MS = 60_000;
export const STEP_MS = STEP_MIN * MIN_MS;
/** Анх нээхэд харуулах агшин: одоогоос нэг цагийн өмнө. */
const BACK_MS = 60 * MIN_MS;

export const floorStep = (ms: number): number => Math.floor(ms / STEP_MS) * STEP_MS;
export const startAt = (now: number): number => floorStep(now - BACK_MS);

/** Холбоосын `at`; буруу бол null. */
export function parseAt(raw: unknown): number | null {
  const ms = typeof raw === 'string' && raw.length <= 40 ? Date.parse(raw) : NaN;
  return Number.isNaN(ms) || ms < 0 ? null : floorStep(ms);
}
export const momentLink = (at: number | null): string =>
  at === null ? '/map/moment' : `/map/moment?at=${encodeURIComponent(new Date(at).toISOString())}`;

export interface Day {
  /** `2026-12-31` */
  date: string;
  from: number;
  hours: number;
}
export function dayAt(at: number, tz: string): Day {
  const date = dateTime(at, tz).slice(0, 10);
  const from = zonedMs(date, '00:00:00', tz);
  const to = zonedMs(addDays(date, 1), '00:00:00', tz);
  return { date, from, hours: (to - from) / 3_600_000 };
}
/** Өөр өдрийн яг тэр цаг; ирээдүй рүү гарахгүй. Огноо буруу (талбарыг цэвэрлэсэн) бол null. */
export function sameTimeOn(date: string, at: number, now: number, tz: string): number | null {
  const ms = zonedMs(date, dateTime(at, tz).slice(11), tz);
  return Number.isNaN(ms) || ms < 0 ? null : Math.min(ms, floorStep(now));
}

/** Бүх машины `at` агшны төлөв. */
export async function loadMoment(at: number, live: () => boolean, fetchFn: typeof fetch = fetch): Promise<UnitState[]> {
  const states: UnitState[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES && live(); page += 1) {
    const qs = new URLSearchParams({ at: new Date(at).toISOString(), limit: String(PAGE_LIMIT) });
    if (cursor) qs.set('after', cursor);
    const p = StatePage.safeParse(await call(`states/at?${qs.toString()}`, {}, fetchFn));
    if (!p.success) throw new GeofencesError(t('Серверийн хариу танигдсангүй'), 0);
    states.push(...parseStates(p.data.data).states);
    cursor = p.data.next_cursor;
    if (!cursor) break;
  }
  return states;
}

export type MomentStatus = UnitStatus | 'none';
export const momentStatus = (s: UnitState | undefined): MomentStatus => (s?.position ? statusOf(s) : 'none');

/** Төлөв тус бүрийн машины тоо; архивласан машин орохгүй (газрын зурагт ч гарахгүй). */
export function countMoment(
  states: readonly UnitState[],
  info: ReadonlyMap<string, UnitInfo>,
): Record<MomentStatus, number> {
  const n: Record<MomentStatus, number> = { moving: 0, idle: 0, stopped: 0, no_gps: 0, offline: 0, none: 0 };
  for (const s of states) if (info.get(s.unit_id)?.active !== false) n[momentStatus(s)] += 1;
  return n;
}
