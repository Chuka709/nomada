// Нэвтэрсэн хэрэглэгчийн session: Keycloak-ийн access/refresh token нь зөвхөн серверт, HttpOnly cookie-д
// шифрлэгдсэн байдлаар (docs/05: token-ыг localStorage-д хадгалахгүй). Браузерт зөвхөн нэр, имэйл очно.
import 'server-only';
import { z } from 'zod';
import { isSecureApp, type ServerEnv } from './env';
import { seal, unseal } from './seal';

export const SESSION_COOKIE = 'nomada_session';
export const AUTH_TX_COOKIE = 'nomada_auth_tx';
/** Cookie-ийн дээд хугацаа; бодит хүчинтэй эсэхийг Keycloak-ийн refresh token шийднэ. */
export const SESSION_TTL_SEC = 12 * 60 * 60;
export const AUTH_TX_TTL_SEC = 10 * 60;
/** Хөтчүүд 4096 байтаас том cookie-г чимээгүй хаядаг — эрт, ойлгомжтой алдаа өгнө. */
const MAX_COOKIE_BYTES = 3900;

const SessionSchema = z.object({
  at: z.string().min(1),
  rt: z.string().min(1),
  /** access token дуусах хугацаа, unix сек. `exp` биш: JWE-ийн `exp` claim (cookie-ийн хугацаа) дарчихна. */
  atExp: z.number().int(),
  sub: z.string().min(1),
  email: z.string(),
});
export type Session = z.infer<typeof SessionSchema>;

const AuthTxSchema = z.object({
  verifier: z.string().min(43),
  state: z.string().min(1),
  nonce: z.string().min(1),
  returnTo: z.string(),
});
export type AuthTx = z.infer<typeof AuthTxSchema>;

export interface CookieSpec {
  name: string;
  value: string;
  options: { httpOnly: true; secure: boolean; sameSite: 'lax'; path: string; maxAge: number };
}

function spec(env: ServerEnv, name: string, value: string, maxAge: number, path = '/'): CookieSpec {
  if (value.length > MAX_COOKIE_BYTES) {
    throw new Error(`${name} cookie хэт том (${String(value.length)} байт) — Keycloak-ийн token-ийн claim-ийг цөөлнө үү`);
  }
  return { name, value, options: { httpOnly: true, secure: isSecureApp(env), sameSite: 'lax', path, maxAge } };
}

export async function sessionCookie(env: ServerEnv, s: Session): Promise<CookieSpec> {
  return spec(env, SESSION_COOKIE, await seal(s, 'session', SESSION_TTL_SEC, env.SESSION_SECRET), SESSION_TTL_SEC);
}

export function clearedSessionCookie(env: ServerEnv): CookieSpec {
  return spec(env, SESSION_COOKIE, '', 0);
}

export async function readSession(env: ServerEnv, raw: string | undefined): Promise<Session | null> {
  const r = SessionSchema.safeParse(await unseal(raw, 'session', env.SESSION_SECRET));
  return r.success ? r.data : null;
}

export async function authTxCookie(env: ServerEnv, tx: AuthTx): Promise<CookieSpec> {
  return spec(env, AUTH_TX_COOKIE, await seal(tx, 'auth-tx', AUTH_TX_TTL_SEC, env.SESSION_SECRET), AUTH_TX_TTL_SEC, '/auth');
}

export function clearedAuthTxCookie(env: ServerEnv): CookieSpec {
  return spec(env, AUTH_TX_COOKIE, '', 0, '/auth');
}

export async function readAuthTx(env: ServerEnv, raw: string | undefined): Promise<AuthTx | null> {
  const r = AuthTxSchema.safeParse(await unseal(raw, 'auth-tx', env.SESSION_SECRET));
  return r.success ? r.data : null;
}

/**
 * Нэвтэрсний дараа буцах хаяг: зөвхөн энэ сайтын зам (`/map?x=1`). `//evil.com`, `/\evil.com`,
 * бүтэн URL зэрэг open redirect-ийг `/map` болгоно.
 */
export function safeReturnTo(to: string | null | undefined): string {
  if (!to || to.length > 512 || !to.startsWith('/') || to.startsWith('//') || to.startsWith('/\\')) return '/map';
  try {
    const u = new URL(to, 'http://x.invalid');
    if (u.origin !== 'http://x.invalid') return '/map';
    // `/.//evil.com`, `/a/..//evil.com` нормчлогдоод `//evil.com` болдог — дахин шалгана.
    const path = u.pathname + u.search;
    return path.startsWith('//') || path.startsWith('/\\') ? '/map' : path;
  } catch {
    return '/map';
  }
}
