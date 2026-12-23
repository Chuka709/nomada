// Аппын API дуудлага. Вэбд `/m/api/*` (BFF): token хөтчид байхгүй, cookie автоматаар явна.
import { z } from 'zod';
import { capabilities } from './capabilities';

// CSP-д `unsafe-eval` байхгүй: zod-ийн JIT-ийг унтраана.
z.config({ jitless: true });

const TIMEOUT_MS = 15_000;

export type FailureKind = 'signed_out' | 'offline' | 'blocked' | 'gone' | 'rejected' | 'server';
export class ApiError extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const Problem = z.union([
  z.object({ detail: z.string() }).transform((x) => x.detail),
  z.object({ error: z.object({ message: z.string() }) }).transform((x) => x.error.message),
]);

export function failureOf(status: number, body: unknown): ApiError {
  const parsed = Problem.safeParse(body);
  const detail = parsed.success ? parsed.data.slice(0, 300) : null;
  if (status === 401) return new ApiError('signed_out', 'Дахин нэвтэрнэ үү');
  if (status === 402 || status === 403)
    return new ApiError('blocked', 'Аппын эрх хаалттай байна. Диспетчертээ хандана уу');
  if (status === 410) return new ApiError('gone', detail ?? 'Холбоос хүчингүй болсон. Диспетчерээсээ шинийг аваарай');
  if (status >= 500) return new ApiError('server', 'Сервер түр ажиллахгүй байна. Хэсэг хүлээгээд дахин оролдоно уу');
  return new ApiError('rejected', detail ?? 'Хүсэлтийг хүлээж авсангүй');
}

async function call<T extends z.ZodType>(schema: T, path: string, body?: unknown): Promise<z.infer<T>> {
  let res: Response;
  let data: unknown;
  try {
    res = await fetch(`${capabilities.apiBase}/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text();
    data = text === '' ? null : safeJson(text);
  } catch {
    throw new ApiError('offline', 'Сүлжээ алга. Холболтоо шалгаад дахин оролдоно уу');
  }
  if (!res.ok) throw failureOf(res.status, data);
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new ApiError('server', 'Серверийн хариу ойлгомжгүй байна. Аппаа шинэчилнэ үү');
  return parsed.data;
}
function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const Profile = z.object({
  id: z.string(),
  name: z.string(),
  login: z.string(),
  organization: z.string(),
  timezone: z.string(),
  unit: z.object({ id: z.string(), name: z.string(), plate_number: z.string().nullable() }).nullable(),
  consent: z.object({ version: z.string(), accepted_at: z.string().nullable() }),
});
export type Profile = z.infer<typeof Profile>;
const Invite = z.object({ name: z.string(), organization: z.string(), login: z.string() });
export type Invite = z.infer<typeof Invite>;

export const getProfile = (): Promise<Profile> => call(Profile, 'my/profile');
export const giveConsent = (version: string): Promise<null> => call(z.null(), 'my/consent', { version });
export const checkInvite = (token: string): Promise<Invite> => call(Invite, 'driver-activation/check', { token });
export const activate = (token: string, pin: string): Promise<{ login: string }> =>
  call(z.object({ login: z.string() }), 'driver-activation', { token, pin });
