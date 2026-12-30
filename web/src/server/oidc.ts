// Keycloak (OIDC) — authorization code + PKCE, сервер талд (BFF). Discovery-г нэг удаа, алдаа гарвал дахин.
import 'server-only';
import * as oidc from 'openid-client';
import { isLocalIssuer, type ServerEnv } from './env';
import type { Session } from './session';

const configs = new Map<string, Promise<oidc.Configuration>>();

/** Issuer-ийн хаягийг дотоод хаягаар солино: token солих, шинэчлэх хүсэлт интернэтээр тойрохгүй. `iss` нь нийтийнхээр үлдэнэ. */
export function internalUrl(url: string, issuer: string, internal: string): string {
  const { origin } = new URL(issuer);
  return url === origin || url.startsWith(`${origin}/`) ? internal + url.slice(origin.length) : url;
}

export function oidcConfig(env: ServerEnv): Promise<oidc.Configuration> {
  const cached = configs.get(env.OIDC_ISSUER);
  if (cached) return cached;
  const internal = env.OIDC_INTERNAL_ORIGIN;
  const config = oidc
    .discovery(new URL(env.OIDC_ISSUER), env.OIDC_CLIENT_ID, undefined, oidc.None(), {
      timeout: Math.ceil(env.OIDC_TIMEOUT_MS / 1000),
      ...(internal
        ? {
            [oidc.customFetch]: (url, options) =>
              fetch(internalUrl(url, env.OIDC_ISSUER, internal), options as RequestInit),
          }
        : {}),
      // Зөвхөн local Keycloak (http://localhost) — production-д https заавал (env.ts). Сан үүнийг
      // «зөвхөн local-д» гэдгийг тодруулах гэж deprecated гэж тэмдэглэсэн.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      ...(isLocalIssuer(env) ? { execute: [oidc.allowInsecureRequests] } : {}),
    })
    .then((c) => {
      c.timeout = Math.ceil(env.OIDC_TIMEOUT_MS / 1000);
      return c;
    })
    .catch((err: unknown) => {
      configs.delete(env.OIDC_ISSUER);
      throw err;
    });
  configs.set(env.OIDC_ISSUER, config);
  return config;
}

export const callbackUrl = (env: ServerEnv): string => `${env.APP_URL}${env.realm.base}/auth/callback`;

/** Token-ий хариунаас session. `tenant_id` claim-гүй token-ыг API ч хүлээж авахгүй — энд эрт татгалзана. */
export function sessionFromTokens(
  env: ServerEnv,
  t: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers,
): Session {
  const claims = t.claims();
  if (!t.refresh_token) throw new Error('Keycloak refresh token буцаасангүй');
  if (!claims) throw new Error('Keycloak ID token буцаасангүй');
  // Суурилуулагч (ADR-0023), платформын ажилтан (ADR-0016) аль ч байгууллагад уягдаагүй.
  if (!env.realm.tenantless && typeof claims['tenant_id'] !== 'string')
    throw new Error('Хэрэглэгчид tenant_id тохируулаагүй');
  const expiresIn = t.expiresIn() ?? 60;
  return {
    at: t.access_token,
    rt: t.refresh_token,
    atExp: Math.floor(Date.now() / 1000) + expiresIn,
    sub: claims.sub,
    email: typeof claims['email'] === 'string' ? claims['email'] : '',
  };
}

// Нэг refresh token-оор зэрэг ирсэн хүсэлтүүд Keycloak-д нэг л удаа очно (rotation + reuse илрүүлэлт
// идэвхтэй үед давхар refresh нь session-ийг цуцална). Энэ нь нэг процесс дотор; олон instance-д
// sticky session эсвэл Valkey-ийн түгжээ хэрэгтэй (production-ий өмнө).
const inflight = new Map<string, Promise<Session>>();

export function refreshSession(env: ServerEnv, s: Session): Promise<Session> {
  let p = inflight.get(s.rt);
  if (!p) {
    p = oidcConfig(env)
      .then((c) => oidc.refreshTokenGrant(c, s.rt))
      .then((t) => sessionFromTokens(env, t))
      .finally(() => setTimeout(() => inflight.delete(s.rt), 5_000));
    inflight.set(s.rt, p);
  }
  return p;
}

/** Keycloak refresh token-ийг татгалзсан (дууссан, цуцлагдсан). Бусад алдаа түр зуурынх: session-ийг устгах шалтгаан биш. */
export const isSessionGone = (err: unknown): boolean =>
  err instanceof oidc.ResponseBodyError && err.error === 'invalid_grant';

/** Session-ийг Keycloak-д дуусгана (баталгаажуулах хуудасгүй). */
export async function endSession(env: ServerEnv, s: Session): Promise<void> {
  const url = (await oidcConfig(env)).serverMetadata().end_session_endpoint;
  if (!url) throw new Error('end_session_endpoint алга');
  const res = await fetch(url, {
    method: 'POST',
    body: new URLSearchParams({ client_id: env.OIDC_CLIENT_ID, refresh_token: s.rt }),
    redirect: 'manual',
    signal: AbortSignal.timeout(env.OIDC_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Keycloak logout: ${String(res.status)}`);
}

/** access token дуусахад 30 сек-ээс бага үлдсэн бол refresh хийнэ. */
export const needsRefresh = (s: Session, nowSec = Date.now() / 1000): boolean => !s.support && s.atExp - nowSec < 30;
