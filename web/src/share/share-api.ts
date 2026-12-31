// Байршил хуваалцах холбоос (M07, ADR-0054): удирдах (`/v1/share-links`) ба зочны талын уншилт.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';
import { whenText } from '@/ui/when';

export const ShareLink = z.object({
  id: z.string(),
  title: z.string(),
  unit: z.object({ id: z.string(), name: z.string() }).nullable(),
  order: z.object({ id: z.string(), number: z.number() }).nullable(),
  state: z.enum(['active', 'paused', 'expired', 'revoked']),
  created_by: z.string(),
  expires_at: z.string(),
  opened_at: z.string().nullable(),
});
export type ShareLink = z.infer<typeof ShareLink>;
const Page = z.object({ data: z.array(ShareLink), next_cursor: z.string().nullable() });
const Made = ShareLink.extend({ token: z.string() });

export type Target = { unit_id: string } | { order_id: string };
/** Хүчинтэй хугацаа, цагаар. */
export const HOURS: readonly (readonly [number, string])[] = [
  [4, t('4 цаг')],
  [24, t('1 хоног')],
  [72, t('3 хоног')],
  [168, t('7 хоног')],
  [720, t('30 хоног')],
];
export const STATE_LABEL: Record<ShareLink['state'], string> = {
  active: t('Идэвхтэй#холбоос'),
  paused: t('Зогссон#холбоос'),
  expired: t('Хугацаа дууссан'),
  revoked: t('Цуцалсан#холбоос'),
};

export async function listLinks(
  q: Partial<Record<'unit_id' | 'order_id' | 'state' | 'after', string>>,
  fetchFn: typeof fetch = fetch,
) {
  return parse(Page, await call(`share-links?${new URLSearchParams(q).toString()}`, {}, fetchFn));
}
export const createLink = async (
  body: Target & { title: string; hours: number },
  fetchFn: typeof fetch = fetch,
): Promise<z.infer<typeof Made>> => parse(Made, await call('share-links', json('POST', body), fetchFn));
export async function revokeLink(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`share-links/${encodeURIComponent(id)}`, { method: 'DELETE' }, fetchFn);
}
const Me = z.object({ permissions: z.array(z.string()) });
/** Хуваалцах эрх. Алдаа бол false: товч л нуугдана. */
export async function canShare(fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const { permissions } = parse(Me, await call('me', {}, fetchFn));
    return permissions.includes('orders.manage') && permissions.includes('positions.view');
  } catch {
    return false;
  }
}
/** Token `#`-ийн ард: серверийн лог, Referer-т үлдэхгүй. */
export const linkUrl = (origin: string, token: string): string => `${origin}/share#${token}`;

// ---------- Зочны тал ----------
export const tokenOf = (hash: string): string | null => /^#(shr_[\w-]{64})$/.exec(hash)?.[1] ?? null;
const Point = z.object({ lat: z.number(), lon: z.number() });
export const SharedLocation = z.object({
  organization: z.string(),
  title: z.string(),
  expires_at: z.string(),
  phase: z.enum(['live', 'waiting', 'on_way', 'arrived', 'delivered', 'failed', 'cancelled']),
  position: Point.extend({ course_deg: z.number().nullable(), at: z.string() }).nullable(),
  moving: z.boolean(),
  destination: Point.nullable(),
  eta: z.object({ at: z.string(), range: z.object({ from: z.string(), to: z.string() }).nullable() }).nullable(),
});
export type SharedLocation = z.infer<typeof SharedLocation>;

/** `null` — холбоос хүчингүй болсон. Сүлжээний алдаа шиднэ. */
export async function openLink(token: string, fetchFn: typeof fetch = fetch): Promise<SharedLocation | null> {
  const res = await fetchFn('/share/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 410) return null;
  if (!res.ok) throw new Error(`share ${String(res.status)}`);
  return SharedLocation.parse(await res.json());
}

const STALE_MS = 10 * 60_000;
export const isStale = (s: SharedLocation, now: number): boolean =>
  s.position !== null && now - Date.parse(s.position.at) > STALE_MS;
export function phaseText(s: SharedLocation, now: number): string {
  if (s.phase === 'live') {
    if (!s.position) return t('Байршил хараахан ирээгүй байна');
    // Холбоогүй машиныг зогсож байна гэж хэлэхгүй.
    if (isStale(s, now)) return t('Сүүлд мэдэгдсэн байршил');
    return s.moving ? t('Явж байна') : t('Зогсож байна');
  }
  return {
    waiting: t('Машин хараахан гараагүй'),
    on_way: t('Замд явж байна'),
    arrived: t('Хүрч ирсэн'),
    delivered: t('Хүргэгдсэн'),
    failed: t('Хүргэж чадаагүй'),
    cancelled: t('Захиалга цуцлагдсан'),
  }[s.phase];
}
export function etaText(s: SharedLocation, now: Date, tz: string): string | null {
  if (!s.eta) return null;
  const { at, range } = s.eta;
  return range
    ? t('Хүрэх цаг: {0} – {1}', whenText(range.from, now, tz), whenText(range.to, now, tz))
    : t('Хүрэх цаг: ойролцоогоор {0}', whenText(at, now, tz));
}
