// M08 «Холболтын түүх» (ADR-0046): `/v1/units/{id}/connections`. React-гүй, тестлэгдэхүйц.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, GeofencesError, parse } from '@/geofences/geofence-api';
import type { Range } from '@/messages/messages-api';

const Connection = z.object({
  connection_id: z.string(),
  state: z.enum(['open', 'closed', 'lost']),
  connected_at: z.string(),
  disconnected_at: z.string().nullable(),
  last_message_at: z.string(),
  close_reason: z.string().nullable(),
  messages: z.number(),
  records: z.number(),
  protocol: z.string(),
  remote_address: z.string().nullable(),
});
export type Connection = z.infer<typeof Connection>;
const Page = z.object({ data: z.array(Connection), next_cursor: z.string().nullable() });
export type ConnectionPage = z.infer<typeof Page>;

export async function loadConnections(
  unitId: string,
  range: Range,
  after: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<ConnectionPage> {
  const q = new URLSearchParams({ from: range.from.toISOString(), to: range.to.toISOString(), limit: '200' });
  if (after) q.set('after', after);
  try {
    return parse(Page, await call(`units/${encodeURIComponent(unitId)}/connections?${q.toString()}`, {}, fetchFn));
  } catch (err) {
    if (err instanceof GeofencesError && err.status === 404) {
      throw new GeofencesError(t('Машин олдсонгүй эсвэл харах эрх танд алга'), 404);
    }
    throw err;
  }
}

const REASONS: Record<string, string> = {
  device_closed: t('Төхөөрөмж өөрөө салсан'),
  network_error: t('Сүлжээ тасарсан'),
  idle_timeout: t('Удаан мэдээ ирээгүй'),
  gateway_restart: t('Манай сервер шинэчлэгдсэн'),
  data_error: t('Эвдэрсэн өгөгдөл ирсэн'),
  device_rejected: t('Бүртгэлгүй эсвэл идэвхгүй болсон'),
  server_error: t('Манай серверийн алдаа'),
  reassigned: t('Өөр машинд шилжүүлсэн'),
};
export function reasonText(c: Connection): string | null {
  if (c.state === 'open') return null;
  if (c.state === 'lost') return t('Салсан мэдээ ирээгүй');
  return REASONS[c.close_reason ?? ''] ?? t('Тодорхойгүй');
}

const endMs = (c: Connection): number => Date.parse(c.disconnected_at ?? c.last_message_at);
/** Нээлттэй бол одоо хүртэл. */
export const lastedMs = (c: Connection, now: number): number =>
  Math.max(0, (c.state === 'open' ? now : endMs(c)) - Date.parse(c.connected_at));

/**
 * Энэ холболтын өмнө хэр удаан холбоогүй байсан. Чимээгүй болоод хаагдсан бол сүүлийн мессежээс нь тооцно.
 * `older` — түүний өмнөх (жагсаалтад дараагийн) холболт. Хуучин сокет
 * хаагдаагүй байхад шинээр холбогдсон бол завсар байгаагүй.
 */
export const offlineBeforeMs = (c: Connection, older: Connection | undefined): number | null =>
  // Өмнөх нь нээлттэй бол сүүлийн мессежийн цаг нь хоцордог: завсрыг таахгүй.
  older && older.state !== 'open'
    ? Math.max(
        0,
        Date.parse(c.connected_at) -
          (older.close_reason === 'idle_timeout' ? Date.parse(older.last_message_at) : endMs(older)),
      )
    : null;

/** Салахаасаа өмнө чимээгүй байсан: сүүлийн мессежийн цагийг тусад нь хэлэх нь утгатай. */
export const silentBeforeEnd = (c: Connection): boolean =>
  c.state === 'lost' ||
  (c.disconnected_at !== null && Date.parse(c.disconnected_at) - Date.parse(c.last_message_at) >= 60_000);
