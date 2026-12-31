// Газрын зургийн хажуугийн жагсаалтын тооцоо (React-гүй): хайлт, төлөв, бүлгийн шүүлт, харагдах мөрийн цонх.
// 20k машин, секунд тутмын шинэчлэлд: хайлтын текст ба эрэмбэ зөвхөн бүртгэл өөрчлөгдөхөд дахин тооцогдоно.
import { localeTag } from '@/i18n/t';
import { hasTag } from './tags';
import type { UnitInfo } from './unit-info';
import { type UnitState, statusOf } from './unit-state';
import { ATTENTION, type ListStatus } from './units-list';

export const SIDE_FILTERS = ['all', 'moving', 'idle', 'stopped', 'no_gps', 'offline'] as const;
/** `offline` — холболтгүй ба огт холбогдоогүй хоёулаа. */
export type SideFilter = (typeof SIDE_FILTERS)[number];

export interface SideUnit {
  info: UnitInfo;
  /** Нэр, дугаар, шошго — жижиг үсгээр, зайгүй («1234УБА» ↔ «1234 УБА»). */
  haystack: string;
}
export interface SideRow extends SideUnit {
  state: UnitState | undefined;
  status: ListStatus;
}

const squash = (s: string): string => s.toLocaleLowerCase(localeTag()).replace(/\s+/g, '');

/** Идэвхтэй машинууд нэрээр. */
export function sideUnits(infos: Iterable<UnitInfo>): SideUnit[] {
  const coll = new Intl.Collator(localeTag(), { numeric: true, sensitivity: 'base' });
  return [...infos]
    .filter((i) => i.active !== false)
    .sort((a, b) => coll.compare(a.name, b.name))
    .map((info) => ({
      info,
      haystack: squash(`${info.name} ${info.plate_number ?? ''} ${info.tags?.join(' ') ?? ''}`),
    }));
}

export interface SideQuery {
  text: string;
  /** Сонгосон бүлэг ба дэд бүлгүүд; null — бүх бүлэг. */
  groups: ReadonlySet<string> | null;
  /** Хоосон — бүх шошго. */
  tag: string;
  status: SideFilter;
  /** Анхаарах төлөвтэй нь эхэнд; үгүй бол нэрээр. */
  attention?: boolean;
}

const matches = (status: ListStatus, f: SideFilter): boolean =>
  f === 'all' || status === f || (f === 'offline' && status === 'never');

/** Мөрүүд ба төлөв бүрийн тоо (тоо нь хайлт, бүлгээр шүүсний дараах — төлөв сонгоход өөрчлөгдөхгүй). */
export function filterSide(
  units: readonly SideUnit[],
  states: ReadonlyMap<string, UnitState>,
  q: SideQuery,
): { rows: SideRow[]; counts: Record<SideFilter, number> } {
  const needle = squash(q.text);
  const counts: Record<SideFilter, number> = { all: 0, moving: 0, idle: 0, stopped: 0, no_gps: 0, offline: 0 };
  const rows: SideRow[] = [];
  for (const u of units) {
    if (needle !== '' && !u.haystack.includes(needle)) continue;
    const { groups } = q;
    if (groups && !u.info.group_ids?.some((g) => groups.has(g))) continue;
    if (q.tag !== '' && !hasTag(u.info.tags, q.tag)) continue;
    const state = states.get(u.info.id);
    const status = !state || state.connection.status === 'never_connected' ? 'never' : statusOf(state);
    counts.all += 1;
    counts[status === 'never' ? 'offline' : status] += 1;
    if (matches(status, q.status)) rows.push({ ...u, state, status });
  }
  // `units` нэрээр ирдэг, эрэмбэ тогтвортой: ижил төлөвтэй нь нэрээр.
  if (q.attention) rows.sort((a, b) => ATTENTION[a.status] - ATTENTION[b.status]);
  return { rows, counts };
}

/** Гүйлгэсэн байрлалд зурах мөрүүд [start, end) — дээр доороо нөөцтэй. */
export function visibleRange(
  scrollTop: number,
  height: number,
  rowHeight: number,
  total: number,
  overscan = 8,
): [start: number, end: number] {
  const first = Math.floor(scrollTop / rowHeight);
  const start = Math.max(0, Math.min(first, total) - overscan);
  return [start, Math.min(total, Math.ceil((scrollTop + height) / rowHeight) + overscan)];
}
