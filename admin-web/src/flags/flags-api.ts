// Туршилтын функц (`/admin/v1/flags`, ADR-0029).
import { z } from 'zod';
import { call } from '@/lib/api';

const Flag = z.object({
  key: z.string(),
  title: z.string(),
  about: z.string(),
  owner: z.string(),
  remove_by: z.string().nullable(),
  overdue: z.boolean(),
  everyone: z.boolean(),
  tenants: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type Flag = z.infer<typeof Flag>;

export const listFlags = async (): Promise<Flag[]> => (await call(z.object({ items: z.array(Flag) }), 'flags')).items;
/** `tenant_id` null — бүгдэд. */
export const setFlag = async (
  key: string,
  body: { tenant_id: string | null; enabled: boolean; reason: string },
): Promise<void> => {
  await call(z.null(), `flags/${encodeURIComponent(key)}`, { method: 'PUT', body });
};

export const flagState = (f: Pick<Flag, 'everyone' | 'tenants'>): string =>
  f.everyone ? 'Бүгдэд нээлттэй' : f.tenants.length > 0 ? `${String(f.tenants.length)} байгууллагад` : 'Унтраалттай';
