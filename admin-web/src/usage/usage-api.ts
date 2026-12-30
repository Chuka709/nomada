// Байгууллагын хэрэглээ (`/admin/v1/usage`, M09).
import { z } from 'zod';
import { call } from '@/lib/api';

const counts = {
  messages: z.number(),
  reports: z.number(),
  api_requests: z.number(),
  alert_emails: z.number(),
  alert_telegrams: z.number(),
  alert_pushes: z.number(),
  webhooks: z.number(),
};
const Day = z.object({ day: z.string(), units: z.number(), ...counts });
export type UsageDay = z.infer<typeof Day>;
export type Counts = Omit<UsageDay, 'day' | 'units'>;
const Tenant = z.object({
  tenant_id: z.string(),
  name: z.string(),
  status: z.string(),
  unit_days: z.number(),
  ...counts,
});
export type UsageTenant = z.infer<typeof Tenant>;
const Overview = z.object({ items: z.array(Tenant), updated_at: z.string().nullable() });
export type Overview = z.infer<typeof Overview>;

export const usageOverview = (days: number): Promise<Overview> => call(Overview, `usage?days=${String(days)}`);
export const tenantUsage = async (id: string, days: number): Promise<UsageDay[]> =>
  (await call(z.object({ days: z.array(Day) }), `tenants/${encodeURIComponent(id)}/usage?days=${String(days)}`)).days;
