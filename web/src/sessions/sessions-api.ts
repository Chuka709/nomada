// Нэвтэрсэн төхөөрөмж (M09, `/v1/me/sessions`).
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';

const Session = z.object({
  id: z.string(),
  current: z.boolean(),
  browser: z.string().nullable(),
  os: z.string().nullable(),
  mobile: z.boolean(),
  ip: z.string().nullable(),
  started_at: z.string(),
  last_seen_at: z.string(),
});
export type Session = z.infer<typeof Session>;
const Sessions = z.object({ data: z.array(Session), other_push_devices: z.number(), new_device_mail: z.boolean() });
export type Sessions = z.infer<typeof Sessions>;

const load = async (fetchFn: typeof fetch): Promise<Sessions> =>
  parse(Sessions, await call('me/sessions', {}, fetchFn));

/** Энэ хөтөч нэргүй бол (энэ боломжоос өмнө нэвтэрсэн) бүртгээд дахин уншина. */
export async function getSessions(userAgent: string, fetchFn: typeof fetch = fetch): Promise<Sessions> {
  const first = await load(fetchFn);
  const me = first.data.find((s) => s.current);
  if (!me || me.browser !== null || me.os !== null) return first;
  try {
    await call('me/sessions/current', json('PUT', { user_agent: userAgent.slice(0, 1_000) }), fetchFn);
    return await load(fetchFn);
  } catch {
    return first;
  }
}
export async function endSession(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`me/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }, fetchFn);
}
export async function endOtherSessions(fetchFn: typeof fetch = fetch): Promise<void> {
  await call('me/sessions', { method: 'DELETE' }, fetchFn);
}
export async function setNewDeviceMail(enabled: boolean, fetchFn: typeof fetch = fetch): Promise<void> {
  await call('me/sessions/mail', json('PUT', { enabled }), fetchFn);
}

export const deviceName = (s: Pick<Session, 'browser' | 'os'>): string =>
  [s.browser, s.os].filter(Boolean).join(', ') || 'Танигдаагүй хөтөч';
