// Танигдаагүй төхөөрөмж (`/admin/v1/unknown-devices`, M08).
import { z } from 'zod';
import { call } from '@/lib/api';

const Device = z.object({
  identifier: z.string(),
  protocol: z.string(),
  last_address: z.string(),
  first_seen: z.string(),
  last_seen: z.string(),
  attempts: z.number(),
});
export type Device = z.infer<typeof Device>;
const Page = z.object({ items: z.array(Device), truncated: z.boolean() });

export const DAYS = [1, 7, 30] as const;
export const MAX_ROWS = 500;
export const listDevices = (days: number): Promise<z.infer<typeof Page>> =>
  call(Page, `unknown-devices?since_days=${String(days)}&limit=${String(MAX_ROWS)}`);
export const assignDevice = async (
  identifier: string,
  body: { tenant_id: string; unit_id: string; protocol: string; reason: string },
): Promise<void> => {
  await call(z.object({ device_id: z.string() }), `unknown-devices/${encodeURIComponent(identifier)}/assign`, {
    method: 'POST',
    body,
  });
};
