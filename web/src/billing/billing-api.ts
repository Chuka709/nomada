// Модуль, үнэ, хүсэлт (`/api/v1/billing/*`, M09, ADR-0024).
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';
import { ITEMS, type Module, type Price } from './module-text';

const Money = z.object({ basis: z.enum(['unit', 'tenant']), amount: z.number() });
const Action = z.enum(['enable', 'cancel']);
const BillingItem = z.object({
  item: z.enum(ITEMS),
  enabled: z.boolean(),
  ends_on: z.string().nullable(),
  price: Money.nullable(),
  next_price: Money.extend({ from: z.string() }).nullable(),
  quantity: z.number(),
  request: z.object({ id: z.string(), action: Action, requested_at: z.string() }).nullable(),
  rejected: z.object({ action: Action, note: z.string().nullable(), decided_at: z.string() }).nullable(),
});
export type BillingItem = z.infer<typeof BillingItem>;
const Overview = z.object({
  month: z.string(),
  units: z.number(),
  total: z.number().nullable(),
  items: z.array(BillingItem),
});
export type Overview = z.infer<typeof Overview>;

export const getBilling = async (fetchFn: typeof fetch = fetch): Promise<Overview> =>
  parse(Overview, await call('billing/modules', {}, fetchFn));
export const requestModule = async (
  body: { module: Module; note?: string } & ({ action: 'enable'; price: Price } | { action: 'cancel' }),
  fetchFn: typeof fetch = fetch,
): Promise<Overview> => parse(Overview, await call('billing/module-requests', json('POST', body), fetchFn));
export const withdrawRequest = async (id: string, fetchFn: typeof fetch = fetch): Promise<Overview> =>
  parse(Overview, await call(`billing/module-requests/${encodeURIComponent(id)}`, { method: 'DELETE' }, fetchFn));

/** Нэг машин нэмэхэд сарын төлбөр хэдээр өсөх. Үнэ дутуу бол `null`. */
export function perUnit(o: Overview): number | null {
  let sum = 0;
  for (const i of o.items) {
    if (!i.enabled) continue;
    if (!i.price) return null;
    if (i.price.basis === 'unit') sum += i.price.amount;
  }
  return sum;
}
