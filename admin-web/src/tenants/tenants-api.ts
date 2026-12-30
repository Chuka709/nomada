// Харилцагч (`/admin/v1/tenants`, M09).
import { z } from 'zod';
import type { Module } from '@/billing/module-text';
import { call } from '@/lib/api';

export const STATUSES = ['active', 'soft_blocked', 'suspended'] as const;
export type Status = (typeof STATUSES)[number];

const Tenant = z.object({
  id: z.string(),
  name: z.string(),
  status: z.enum(STATUSES),
  unit_limit: z.number(),
  timezone: z.string(),
  units: z.number(),
  active_devices: z.number(),
  created_at: z.string(),
});
export type Tenant = z.infer<typeof Tenant>;
const Detail = Tenant.extend({
  owners: z.array(
    z.object({ name: z.string(), email: z.string().nullable(), status: z.string(), joined: z.boolean() }),
  ),
  months: z.array(z.object({ month: z.string(), units: z.number() })),
  rule_load: z.object({ cost: z.number(), limit: z.number(), custom: z.boolean(), rules: z.number() }),
});
export type TenantDetail = z.infer<typeof Detail>;
const Json = z.record(z.string(), z.unknown()).nullable();
const HistoryItem = z.object({
  id: z.string(),
  at: z.string(),
  staff_name: z.string(),
  action: z.string(),
  object_id: z.string().nullable(),
  reason: z.string().nullable(),
  before: Json,
  after: Json,
});
export type HistoryItem = z.infer<typeof HistoryItem>;
const History = z.object({ items: z.array(HistoryItem), next_before: z.string().nullable() });
export type History = z.infer<typeof History>;

const path = (id: string, rest = ''): string => `tenants/${encodeURIComponent(id)}${rest}`;

export const listTenants = async (): Promise<Tenant[]> =>
  (await call(z.object({ items: z.array(Tenant) }), 'tenants')).items;
export const getTenant = (id: string): Promise<TenantDetail> => call(Detail, path(id));
export const tenantHistory = (id: string, before: string | null): Promise<History> =>
  call(History, path(id, `/history?limit=20${before ? `&before=${before}` : ''}`));
export const createTenant = async (body: {
  name: string;
  unit_limit: number;
  timezone: string;
  modules: Module[];
  reason: string;
}): Promise<string> => (await call(z.object({ id: z.string() }), 'tenants', { method: 'POST', body })).id;
export const updateTenant = async (
  id: string,
  body: { name?: string; unit_limit?: number; status?: Status; reason: string },
): Promise<void> => {
  await call(z.null(), path(id), { method: 'PATCH', body });
};
/** `limit` null — машины тооноос тооцдог үндсэн хязгаар. */
export const setRuleLimit = async (id: string, body: { limit: number | null; reason: string }): Promise<void> => {
  await call(z.null(), path(id, '/rule-limit'), { method: 'PUT', body });
};
const DataExport = z.object({
  id: z.string(),
  by_staff: z.boolean(),
  status: z.enum(['queued', 'running', 'ready', 'failed', 'expired']),
  units_done: z.number(),
  units_total: z.number(),
  bytes: z.number().nullable(),
  created_at: z.string(),
  expires_at: z.string().nullable(),
  links: z.array(z.object({ email: z.string(), state: z.enum(['pending', 'sent', 'failed', 'skipped']) })),
});
export type DataExport = z.infer<typeof DataExport>;
export const listDataExports = async (id: string): Promise<DataExport[]> =>
  (await call(z.object({ items: z.array(DataExport) }), path(id, '/data-exports'))).items;
export const sendDataExport = async (id: string, reason: string): Promise<'sent' | 'preparing'> =>
  (
    await call(z.object({ result: z.enum(['sent', 'preparing']) }), path(id, '/data-exports'), {
      method: 'POST',
      body: { reason },
    })
  ).result;
const ViewUser = z.object({ id: z.string(), name: z.string(), email: z.string().nullable(), role: z.string() });
export type ViewUser = z.infer<typeof ViewUser>;
export const listViewUsers = async (id: string): Promise<ViewUser[]> =>
  (await call(z.object({ items: z.array(ViewUser) }), path(id, '/support-view/users'))).items;
/** Нэг удаагийн холбоос (ADR-0030). */
export const createSupportView = (id: string, user: string, reason: string): Promise<{ url: string }> =>
  call(z.object({ url: z.url({ protocol: /^https?$/ }) }), path(id, '/support-view'), {
    method: 'POST',
    body: { user_id: user, reason },
  });
const Mails = z.object({ sent: z.number(), failed: z.number(), pending: z.number() }).optional();
const Closing = z.object({
  tenant_id: z.string(),
  tenant_name: z.string(),
  state: z.enum(['waiting', 'confirmed', 'running', 'done']),
  ready: z.boolean(),
  closed_at: z.string(),
  purge_after: z.string(),
  exported_at: z.string().nullable(),
  draft_invoices: z.number(),
  confirmed_by: z.string().nullable(),
  confirmed_at: z.string().nullable(),
  error: z.string().nullable(),
  counts: z.object({
    rows: z.record(z.string(), z.number()),
    files: z.number().default(0),
    accounts: z.number().default(0),
    positions: z.number().default(0),
    raw_packets: z.number().default(0),
    device_connections: z.number().default(0),
  }),
  finished_at: z.string().nullable(),
  mails: z.object({ closed: Mails, reminder: Mails, deleted: Mails }),
});
export type Closing = z.infer<typeof Closing>;
export const listClosings = async (): Promise<Closing[]> =>
  (await call(z.object({ items: z.array(Closing) }), 'tenants/closings')).items;
export const purgeTenant = async (id: string, body: { name: string; reason: string }): Promise<void> => {
  await call(z.unknown(), path(id, '/purge'), { method: 'POST', body });
};
/** Утсаа гээсэн эзэн: хуучин апп салж, шинээр тохируулах холбоос бүртгэлтэй и-мэйл рүү нь очно. */
export const resetOwnerMfa = async (
  id: string,
  body: { email: string; reason: string },
): Promise<{ email_sent: boolean }> =>
  call(z.object({ email_sent: z.boolean() }), path(id, '/owner/reset-mfa'), { method: 'POST', body });
export const inviteOwner = async (
  id: string,
  body: { name: string; email: string; reason: string },
): Promise<{ email_sent: boolean }> =>
  call(z.object({ email_sent: z.boolean() }), path(id, '/owner'), { method: 'POST', body });
