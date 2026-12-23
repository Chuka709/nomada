// Үнийн жагсаалтын тооцоо (UI-гүй, тестлэгдэнэ).
import type { PriceRow } from './billing-api';
import type { Item } from './module-text';

/** Улаанбаатарын цагаар энэ сар, YYYY-MM. */
export const thisMonth = (now = new Date()): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ulaanbaatar', year: 'numeric', month: '2-digit' })
    .format(now)
    .slice(0, 7);

export function addMonths(month: string, n: number): string {
  const total = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + n;
  return `${String(Math.floor(total / 12))}-${String((total % 12) + 1).padStart(2, '0')}`;
}

/** Үнэ солигдох боломжтой сарууд. Энэ сараас зөвхөн анхны үнэ. */
export const startMonths = (month: string, first: boolean): string[] =>
  Array.from({ length: 12 }, (_, i) => addMonths(month, first ? i : i + 1));

export interface PriceLine {
  current: PriceRow | null;
  previous: PriceRow | null;
  /** Товлосон, ойрхон нь эхэндээ. */
  planned: PriceRow[];
}
export function priceLine(rows: readonly PriceRow[], item: Item, month: string): PriceLine {
  const own = rows.filter((r) => r.item === item).sort((a, b) => (a.from < b.from ? 1 : -1));
  const past = own.filter((r) => r.from <= month);
  return { current: past[0] ?? null, previous: past[1] ?? null, planned: own.filter((r) => r.from > month).reverse() };
}
