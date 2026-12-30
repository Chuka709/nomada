// Дэмжлэгийн ажилтан хэрэглэгчээр харах (ADR-0030): холбоосын token → API → шифрлэсэн session cookie.
import 'server-only';
import { z } from 'zod';
import type { ServerEnv } from './env';
import type { Session } from './session';

const Opened = z.object({
  token: z.string().min(1),
  expires_at: z.iso.datetime({ offset: true }),
  user_id: z.string(),
  email: z.string().nullable(),
  name: z.string(),
});

/** `gone` — холбоос хүчингүй (нээгдсэн, 2 минут өнгөрсөн). Бусад алдаа throw. */
export async function openSupportView(
  env: ServerEnv,
  token: string,
  fetchFn: typeof fetch = fetch,
): Promise<Session | 'gone'> {
  const res = await fetchFn(`${env.API_URL}/v1/support-view/open`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
    signal: AbortSignal.timeout(env.API_TIMEOUT_MS),
    cache: 'no-store',
  });
  if (res.status === 410 || res.status === 400) return 'gone';
  if (!res.ok) throw new Error(`support-view/open: ${String(res.status)}`);
  const s = Opened.parse(await res.json());
  const session: Session = {
    at: s.token,
    rt: '-',
    atExp: Math.floor(Date.parse(s.expires_at) / 1000),
    sub: s.user_id,
    email: s.email ?? s.name,
    support: true,
  };
  return session;
}

/** Хүрэхгүй бол алгасна: cookie устна, session өөрөө 1 цагийн дотор дуусна. */
export async function endSupportView(env: ServerEnv, s: Session, fetchFn: typeof fetch = fetch): Promise<void> {
  try {
    await fetchFn(`${env.API_URL}/v1/support-view/end`, {
      method: 'POST',
      headers: { authorization: `Bearer ${s.at}` },
      signal: AbortSignal.timeout(env.API_TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch (err) {
    console.error('Харах горимыг API-д дуусгаж чадсангүй:', err);
  }
}
