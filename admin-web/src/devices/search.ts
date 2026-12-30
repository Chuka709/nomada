// Бүх байгууллагаас төхөөрөмж хайх (`/admin/v1/devices/search`, M09, ADR-0045).
import { z } from 'zod';
import { ApiError, call } from '@/lib/api';

const Found = z.object({
  id: z.string(),
  tenant_id: z.string(),
  tenant_name: z.string(),
  tenant_status: z.string(),
  unit_name: z.string(),
  plate_number: z.string().nullable(),
  unit_status: z.string(),
  device_identifier: z.string(),
  protocol: z.string(),
  model: z.string().nullable(),
  sim_phone: z.string().nullable(),
  sim_iccid: z.string().nullable(),
  sim_operator: z.string().nullable(),
  installed_at: z.string(),
  removed_at: z.string().nullable(),
});
export type FoundDevice = z.infer<typeof Found>;
const Result = z.object({ items: z.array(Found), truncated: z.boolean() });
export type SearchResult = z.infer<typeof Result>;

export const MIN_LENGTH = 4;
/** Сервер ч ингэж цэвэрлэнэ: зай, зураас, хаалт, «+» дугаарт хамаарахгүй. */
export const cleanQuery = (q: string): string => q.replace(/[\s()+-]/g, '');

/** Хайлт бүртгэлд орох тул бичих бүрт биш, товч дарахад л илгээнэ. */
export async function searchDevices(query: string, fetchFn?: typeof fetch): Promise<SearchResult> {
  try {
    return await call(Result, 'devices/search', { method: 'POST', body: { query } }, fetchFn);
  } catch (err) {
    // POST-ийн «хийгдсэн эсэхийг шалга» нь хайлтад хамаагүй.
    if (err instanceof ApiError && [0, 502, 504].includes(err.status))
      throw new ApiError('Сервер хариу өгсөнгүй. Дахин оролдоно уу', err.status);
    throw err;
  }
}

export function unitNote(d: Pick<FoundDevice, 'unit_status' | 'removed_at' | 'tenant_status'>): string | null {
  if (d.removed_at !== null) return null;
  if (d.tenant_status === 'suspended') return 'Гэрээ зогссон: өгөгдөл хүлээж авахгүй';
  if (d.unit_status === 'deleted') return 'Машин устсан';
  if (d.unit_status !== 'active') return 'Машин идэвхгүй: өгөгдөл хүлээж авахгүй';
  return null;
}
