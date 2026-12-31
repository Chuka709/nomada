// «Өмнөх үетэй харьцуулалт» хүснэгт: ижил машины гүйлт, хугацаа, аялал хоёр үед, хураангуйтай ижил дүрмээр.
import type { T } from '../i18n/t';
import type { Cell, Row } from './tables';
import { addDays, dayCount } from './zone';

/** Сарын эхнээс ийм урт үеийг өмнөх сарын ижил өдрүүдтэй; богиныг (долоо хоног, өдөр) яг өмнөх өдрүүдтэй нь. */
const MONTH_LIKE_DAYS = 8;
const shiftMonth = (first: string, n: number): string => {
  const [y = 0, m = 1] = first.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
};
export interface Period {
  from: string;
  to: string;
}
/** Бүтэн сар → өмнөх бүтэн сар, сарын эхэн → өмнөх сарын ижил өдрүүд, бусад нь яг өмнөх ижил урттай үе. */
export function previousPeriod(from: string, to: string): Period {
  const n = dayCount(from, to);
  const before = addDays(from, -1);
  if (from.endsWith('-01') && n >= MONTH_LIKE_DAYS) {
    const next = addDays(to, 1);
    if (next.endsWith('-01')) {
      const months = (Number(next.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(next.slice(5, 7)) - Number(from.slice(5, 7));
      return { from: shiftMonth(from, -months), to: before };
    }
    if (from.slice(0, 7) === to.slice(0, 7)) {
      const start = shiftMonth(from, -1);
      const end = addDays(start, n - 1);
      return { from: start, to: end < before ? end : before };
    }
  }
  return { from: addDays(from, -n), to: before };
}

/** Өмнөх нь 0 бол хувь утгагүй. */
export const percent = (now: number, before: number): number | null => (before > 0 ? Math.round(((now - before) / before) * 100) : null);

/** `now`, `before` — хураангуйн мөр; `key` — түүний баганын утга. */
export function compareRow(who: Row, now: Row | undefined, before: Row | undefined, key: (row: Row, k: string) => Cell, t: T): Row {
  const of = (row: Row | undefined, k: string): number | null => {
    const v = row && key(row, k);
    return typeof v === 'number' ? v : null;
  };
  const [a, b] = [of(now, 'km'), of(before, 'km')];
  const both = a !== null && b !== null;
  const note = both ? null : a === null && b === null ? 'Хоёр үед мэдээлэлгүй' : a === null ? 'Энэ үед мэдээлэлгүй' : 'Өмнөх үед мэдээлэлгүй';
  return [
    ...who, a, b, both ? Math.round((a - b) * 100) / 100 : null, both ? percent(a, b) : null,
    of(now, 'drive'), of(before, 'drive'), of(now, 'trips'), of(before, 'trips'), of(now, 'days'), of(before, 'days'), note && t(note),
  ];
}
