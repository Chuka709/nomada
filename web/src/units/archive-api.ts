// Машины архив (M06, ADR-0024): архивлах, сэргээх, буруу нэмснийг 24 цагт устгах.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';

const ArchivedUnit = z.object({
  id: z.string(),
  name: z.string(),
  plate_number: z.string().nullable(),
  type: z.string(),
  icon: z.string().nullable(),
  color: z.string().nullable(),
  created_at: z.string(),
  archived_at: z.string(),
});
export type ArchivedUnit = z.infer<typeof ArchivedUnit>;
const Page = z.object({ data: z.array(ArchivedUnit), next_cursor: z.string().nullable() });
export type ArchivedPage = z.infer<typeof Page>;

export async function listArchived(
  q: string,
  after: string | null = null,
  fetchFn: typeof fetch = fetch,
): Promise<ArchivedPage> {
  const p = new URLSearchParams({ limit: '50' });
  if (q.trim()) p.set('q', q.trim());
  if (after) p.set('after', after);
  return parse(Page, await call(`archived-units?${p.toString()}`, {}, fetchFn));
}

const path = (id: string): string => `units/${encodeURIComponent(id)}`;
export async function archiveUnit(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`${path(id)}/archive`, json('POST', {}), fetchFn);
}
/** `true` — архивлахад салгасан төхөөрөмж буцаж холбогдсон. */
export async function restoreUnit(id: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
  const body = await call(`${path(id)}/restore`, json('POST', {}), fetchFn);
  return parse(z.object({ device_restored: z.boolean() }), body).device_restored;
}
export async function deleteUnit(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(path(id), { method: 'DELETE' }, fetchFn);
}

/** Бүртгэснээс хойш 24 цагт л устгана (API мөн шалгана). */
export const canDelete = (createdAt: string | undefined, now: number): boolean =>
  createdAt !== undefined && now - Date.parse(createdAt) < 86_400_000;

export const ARCHIVE_TEXT = t(
  'Машин газрын зураг, жагсаалт, тайлангаас гарч, өгөгдөл хүлээн авахаа болино. Төхөөрөмж, жолооч нь чөлөөлөгдөнө. Энэ сарын төлбөрт орсон хэвээр, дараа сараас хасагдана. Түүх нь хадгалагдах тул хүссэн үедээ сэргээж болно.',
);
export const DELETE_TEXT = t('Буруу нэмсэн машиныг устгана. Төлбөрт орохгүй, буцаах боломжгүй.');
export const RESTORE_TEXT = t(
  'Машин жагсаалт, газрын зурагт буцаж гарна. Энэ сарын төлбөрт бүтнээр орно; энэ сард аль хэдийн орсон бол дахин нэмэгдэхгүй.',
);
