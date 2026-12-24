// Нэвтрэлтийн түүх (M09): `/v1/login-events`.
import { z } from 'zod';
import { call, parse } from '@/geofences/geofence-api';
import { dateTime } from '@/reports/report-format';
import { deviceName } from '@/sessions/sessions-api';
import { loginResult } from './login-text';

const Entry = z.object({
  id: z.string(),
  at: z.string(),
  user: z.object({ id: z.string(), name: z.string(), email: z.string().nullable(), driver_id: z.string().nullable() }),
  failure: z.string().nullable(),
  browser: z.string().nullable(),
  os: z.string().nullable(),
  ip: z.string().nullable(),
});
export type LoginEntry = z.infer<typeof Entry>;
const Page = z.object({ data: z.array(Entry), next_cursor: z.string().nullable() });
export type LoginPage = z.infer<typeof Page>;

/** Түүхийг 90 хоног хадгална. */
export const DAYS = [7, 30, 90] as const;
export interface LoginFilter {
  days: (typeof DAYS)[number];
  /** '' | хэрэглэгчийн id | `kind:staff`, `kind:driver` | `driver:<жолоочийн id>`. */
  who: string;
  result: '' | 'success' | 'failure';
}

export function loginQuery(f: LoginFilter, after: string | null, now: number): string {
  const p = new URLSearchParams({ limit: '100', from: new Date(now - f.days * 86_400_000).toISOString() });
  if (f.who.startsWith('kind:')) p.set('kind', f.who.slice(5));
  else if (f.who.startsWith('driver:')) p.set('driver_id', f.who.slice(7));
  else if (f.who) p.set('user_id', f.who);
  if (f.result) p.set('result', f.result);
  if (after) p.set('after', after);
  return p.toString();
}
export async function listLogins(
  f: LoginFilter,
  after: string | null = null,
  fetchFn: typeof fetch = fetch,
): Promise<LoginPage> {
  return parse(Page, await call(`login-events?${loginQuery(f, after, Date.now())}`, {}, fetchFn));
}

export const resultText = (e: LoginEntry): string => loginResult(e.failure, e.user.driver_id !== null);
export const deviceText = (e: LoginEntry): string | null =>
  e.failure !== null || (!e.browser && !e.os) ? null : deviceName(e);

export interface Attempt {
  /** Хамгийн сүүлийнх. */
  e: LoginEntry;
  time: string;
  count: number;
  /** Эхнийх. */
  since: string;
}
/** Нэг хүний дараалсан ижил бүтэлгүй оролдлого нэг мөр: нууц үг таах оролдлого жагсаалтыг дүүргэхгүй. */
export function byDay(entries: readonly LoginEntry[], tz: string): { day: string; attempts: Attempt[] }[] {
  const out: { day: string; attempts: Attempt[] }[] = [];
  for (const e of entries) {
    const text = dateTime(Date.parse(e.at), tz);
    const day = text.slice(0, 10);
    const time = text.slice(11, 16);
    let group = out.at(-1);
    if (group?.day !== day) {
      group = { day, attempts: [] };
      out.push(group);
    }
    const last = group.attempts.at(-1);
    if (
      last &&
      e.failure !== null &&
      last.e.failure === e.failure &&
      last.e.user.id === e.user.id &&
      last.e.ip === e.ip
    ) {
      last.count += 1;
      last.since = time;
    } else group.attempts.push({ e, time, count: 1, since: time });
  }
  return out;
}
