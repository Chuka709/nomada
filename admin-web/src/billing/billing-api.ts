// Үнэ, модуль, хүсэлт (`/admin/v1/prices`, `/module-requests`, `/tenants/:id/modules`, ADR-0024).
import { z } from 'zod';
import { call } from '@/lib/api';
import { type Item, ITEMS, type Module, MODULES, type Price } from './module-text';

const Basis = z.enum(['unit', 'tenant']);
const Money = z.object({ basis: Basis, amount: z.number() });
const PriceRow = Money.extend({ item: z.enum(ITEMS), from: z.string() });
export type PriceRow = z.infer<typeof PriceRow>;
const TenantItem = z.object({
  item: z.enum(ITEMS),
  enabled: z.boolean(),
  ends_on: z.string().nullable(),
  price: Money.extend({ contract: z.boolean() }).nullable(),
  next_price: Money.extend({ from: z.string() }).nullable(),
  quantity: z.number(),
});
export type TenantItem = z.infer<typeof TenantItem>;
const Request = z.object({
  id: z.string(),
  tenant_id: z.string(),
  tenant_name: z.string(),
  module: z.enum(MODULES),
  action: z.enum(['enable', 'cancel']),
  status: z.enum(['pending', 'approved', 'rejected', 'withdrawn']),
  price: Money.nullable(),
  current_price: Money.nullable(),
  note: z.string().nullable(),
  requested_by: z.string().nullable(),
  requested_at: z.string(),
  decided_at: z.string().nullable(),
  decision_note: z.string().nullable(),
  units: z.number(),
});
export type ModuleRequest = z.infer<typeof Request>;
const list = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item) });

/** `from`: YYYY-MM. `basis: null` — гэрээний үнийг дуусгах. */
export type PriceInput = (Price | { basis: null; amount: null }) & { from: string; reason: string };

export const listPrices = async (): Promise<PriceRow[]> => (await call(list(PriceRow), 'prices')).items;
export const setPrice = async (item: Item, body: PriceInput): Promise<void> => {
  await call(z.null(), `prices/${item}`, { method: 'PUT', body });
};
const tenantPath = (id: string): string => `tenants/${encodeURIComponent(id)}`;
export const tenantItems = async (id: string): Promise<TenantItem[]> =>
  (await call(list(TenantItem), `${tenantPath(id)}/modules`)).items;
export const setModule = async (id: string, module: Module, enabled: boolean, reason: string): Promise<void> => {
  await call(z.null(), `${tenantPath(id)}/modules/${module}`, { method: 'PUT', body: { enabled, reason } });
};
export const setTenantPrice = async (id: string, item: Item, body: PriceInput): Promise<void> => {
  await call(z.null(), `${tenantPath(id)}/prices/${item}`, { method: 'PUT', body });
};
export const listRequests = async (state: 'pending' | 'decided', tenant?: string): Promise<ModuleRequest[]> =>
  (
    await call(
      list(Request),
      `module-requests?state=${state}${tenant ? `&tenant_id=${encodeURIComponent(tenant)}` : ''}`,
    )
  ).items;
export const decideRequest = async (id: string, approve: boolean, reason: string): Promise<void> => {
  await call(z.null(), `module-requests/${encodeURIComponent(id)}/decision`, {
    method: 'POST',
    body: { approve, reason },
  });
};
