// Keycloak (OIDC) — authorization code + PKCE, сервер талд (BFF). Discovery-г нэг удаа, алдаа гарвал дахин.
import 'server-only';
import * as oidc from 'openid-client';
import { isLocalIssuer, type ServerEnv } from './env';
import type { Session } from './session';

let configPromise: Promise<oidc.Configuration> | undefined;

export function oidcConfig(env: ServerEnv): Promise<oidc.Configuration> {
  configPromise ??= oidc
    .discovery(new URL(env.OIDC_ISSUER), env.OIDC_CLIENT_ID, undefined, oidc.None(), {
      timeout: Math.ceil(env.OIDC_TIMEOUT_MS / 1000),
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
      configPromise = undefined;
      throw err;
    });
  return configPromise;
}

export const callbackUrl = (env: ServerEnv): string => `${env.APP_URL}/auth/callback`;

/** Token-ий хариунаас session. `tenant_id` claim-гүй token-ыг API ч хүлээж авахгүй — энд эрт татгалзана. */
export function sessionFromTokens(t: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers): Session {
  const claims = t.claims();
  if (!t.refresh_token) throw new Error('Keycloak refresh token буцаасангүй');
  if (!claims) throw new Error('Keycloak ID token буцаасангүй');
  if (typeof claims['tenant_id'] !== 'string') throw new Error('Хэрэглэгчид tenant_id тохируулаагүй');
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
      .then(sessionFromTokens)
      .finally(() => setTimeout(() => inflight.delete(s.rt), 5_000));
    inflight.set(s.rt, p);
  }
  return p;
}

/** access token дуусахад 30 сек-ээс бага үлдсэн бол refresh хийнэ. */
export const needsRefresh = (s: Session, nowSec = Date.now() / 1000): boolean => s.atExp - nowSec < 30;
