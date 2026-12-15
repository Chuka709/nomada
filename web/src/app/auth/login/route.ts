import * as oidc from 'openid-client';
import { NextResponse, type NextRequest } from 'next/server';
import { serverEnv } from '@/server/env';
import { callbackUrl, oidcConfig } from '@/server/oidc';
import { authTxCookie, safeReturnTo } from '@/server/session';

// GET /auth/login?to=/map → Keycloak-ийн нэвтрэх хуудас (code + PKCE S256, state, nonce).
export async function GET(req: NextRequest): Promise<Response> {
  const env = serverEnv();
  let config: oidc.Configuration;
  try {
    config = await oidcConfig(env);
  } catch (err) {
    console.error('Keycloak discovery амжилтгүй:', err);
    return new Response('Нэвтрэлтийн сервер (Keycloak) хариу өгсөнгүй. Түр хүлээгээд дахин оролдоно уу.', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  const verifier = oidc.randomPKCECodeVerifier();
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: callbackUrl(env),
    scope: 'openid email',
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: 'S256',
    state,
    nonce,
  });
  const res = NextResponse.redirect(url, 302);
  const c = await authTxCookie(env, {
    verifier,
    state,
    nonce,
    returnTo: safeReturnTo(req.nextUrl.searchParams.get('to')),
  });
  res.cookies.set(c.name, c.value, c.options);
  res.headers.set('cache-control', 'no-store');
  return res;
}
