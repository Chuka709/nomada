// Centrifugo-гийн холболтын токен: `POST /api/v1/realtime/token` (BFF proxy → API). Токен 10 мин хүчинтэй,
// хэрэглэгчийн эрхийн сувгуудад (tenant-ийн эсвэл олгосон бүлгүүдийн, ADR-0011); эрх хүрэхгүй бол API 403.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { AuthRequiredError } from '@/units/load-states';

export const TOKEN_TIMEOUT_MS = 10_000;

const TokenResponse = z.object({
  token: z.string().min(1),
  url: z.string().regex(/^wss?:\/\//),
  channels: z.array(z.string()),
});
export type RealtimeToken = z.infer<typeof TokenResponse>;

export class RealtimeForbiddenError extends Error {
  constructor() {
    super(t('Бодит цагийн шинэчлэл энэ хэрэглэгчид нээгдээгүй'));
    this.name = 'RealtimeForbiddenError';
  }
}

export async function fetchRealtimeToken(
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = TOKEN_TIMEOUT_MS,
  purpose: 'positions' | 'alerts' | 'chat' = 'positions',
): Promise<RealtimeToken> {
  const res = await fetchFn('/api/v1/realtime/token', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ purpose }),
    signal: AbortSignal.timeout(timeoutMs),
    cache: 'no-store',
  });
  if (res.status === 401) throw new AuthRequiredError();
  if (res.status === 403) throw new RealtimeForbiddenError();
  if (!res.ok) throw new Error(t('Бодит цагийн токен: HTTP {0}', String(res.status)));
  const r = TokenResponse.safeParse(await res.json());
  if (!r.success) throw new Error(t('Бодит цагийн токен: хариуны хэлбэр буруу'));
  return r.data;
}
