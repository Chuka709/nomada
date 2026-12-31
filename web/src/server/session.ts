// Нэвтэрсэн хэрэглэгчийн session: Keycloak-ийн access/refresh token нь зөвхөн серверт, HttpOnly cookie-д
// шифрлэгдсэн байдлаар (docs/05: token-ыг localStorage-д хадгалахгүй). Браузерт зөвхөн нэр, имэйл очно.
import 'server-only';
import { z } from 'zod';
import { isSecureApp, type Realm, type ServerEnv, STAFF } from './env';
import { seal, unseal } from './seal';

/** Ажилтны session: серверийн хуудсууд уншина. */
export const SESSION_COOKIE = STAFF.sessionCookie;
/** Keycloak-ийн нэвтрэх хуудасны хугацаатай (30 минут) тэнцүү: нууц үг солих, апп холбох удаан байж болно. */
export const AUTH_TX_TTL_SEC = 30 * 60;
/** Хөтчүүд 4096 байтаас том cookie-г чимээгүй хаядаг — эрт, ойлгомжтой алдаа өгнө. */
const MAX_COOKIE_BYTES = 3900;

const SessionSchema = z.object({
  at: z.string().min(1),
  rt: z.string().min(1),
  /** access token дуусах хугацаа, unix сек. `exp` биш: JWE-ийн `exp` claim (cookie-ийн хугацаа) дарчихна. */
  atExp: z.number().int(),
  sub: z.string().min(1),
  email: z.string(),
  /** Дэмжлэгийн ажилтан хэрэглэгчээр харж байна (ADR-0030): `at` нь Keycloak-ийнх биш, сунгахгүй. */
  support: z.literal(true).optional(),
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

function spec(env: ServerEnv, name: string, value: string, maxAge: number, path: string): CookieSpec {
  if (value.length > MAX_COOKIE_BYTES) {
    throw new Error(
      `${name} cookie хэт том (${String(value.length)} байт) — Keycloak-ийн token-ийн claim-ийг цөөлнө үү`,
    );
  }
  return { name, value, options: { httpOnly: true, secure: isSecureApp(env), sameSite: 'lax', path, maxAge } };
}

// Зорилго (audience) нь тал бүрд өөр: жолоочийн cookie-г ажилтны session болгож солих боломжгүй.
const purpose = (env: ServerEnv, what: 'session' | 'auth-tx'): string =>
  env.realm.kind === 'staff' ? what : `${env.realm.kind}-${what}`;
const sessionPath = (env: ServerEnv): string => env.realm.base || '/';
const txPath = (env: ServerEnv): string => `${env.realm.base}/auth`;

export async function sessionCookie(env: ServerEnv, s: Session): Promise<CookieSpec> {
  const { sessionCookie: name, sessionTtlSec: ttl } = env.realm;
  return spec(env, name, await seal(s, purpose(env, 'session'), ttl, env.SESSION_SECRET), ttl, sessionPath(env));
}

export function clearedSessionCookie(env: ServerEnv): CookieSpec {
  return spec(env, env.realm.sessionCookie, '', 0, sessionPath(env));
}

export async function readSession(env: ServerEnv, raw: string | undefined): Promise<Session | null> {
  const r = SessionSchema.safeParse(await unseal(raw, purpose(env, 'session'), env.SESSION_SECRET));
  return r.success ? r.data : null;
}

export async function authTxCookie(env: ServerEnv, tx: AuthTx): Promise<CookieSpec> {
  const value = await seal(tx, purpose(env, 'auth-tx'), AUTH_TX_TTL_SEC, env.SESSION_SECRET);
  return spec(env, env.realm.txCookie, value, AUTH_TX_TTL_SEC, txPath(env));
}

export function clearedAuthTxCookie(env: ServerEnv): CookieSpec {
  return spec(env, env.realm.txCookie, '', 0, txPath(env));
}

export async function readAuthTx(env: ServerEnv, raw: string | undefined): Promise<AuthTx | null> {
  const r = AuthTxSchema.safeParse(await unseal(raw, purpose(env, 'auth-tx'), env.SESSION_SECRET));
  return r.success ? r.data : null;
}

/**
 * Нэвтэрсний дараа буцах хаяг: зөвхөн энэ сайтын зам (`/map?x=1`). `//evil.com`, `/\evil.com`,
 * бүтэн URL зэрэг open redirect-ийг нүүр хуудас болгоно. Жолоочийн апп `/m/` дотроо л буцна.
 */
export function safeReturnTo(to: string | null | undefined, realm: Realm = STAFF): string {
  if (!to || to.length > 512 || !to.startsWith('/') || to.startsWith('//') || to.startsWith('/\\')) return realm.home;
  try {
    const u = new URL(to, 'http://x.invalid');
    if (u.origin !== 'http://x.invalid') return realm.home;
    // `/.//evil.com`, `/a/..//evil.com` нормчлогдоод `//evil.com` болдог — дахин шалгана.
    const path = u.pathname + u.search;
    return path.startsWith('//') || path.startsWith('/\\') || !path.startsWith(`${realm.base}/`) ? realm.home : path;
  } catch {
    return realm.home;
  }
}
