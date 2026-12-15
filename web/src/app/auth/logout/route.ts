import * as oidc from 'openid-client';
import { NextResponse, type NextRequest } from 'next/server';
import { serverEnv } from '@/server/env';
import { oidcConfig } from '@/server/oidc';
import { isSameOrigin } from '@/server/same-origin';
import { clearedSessionCookie } from '@/server/session';

// POST /auth/logout → session cookie-г устгаж, Keycloak-ийн SSO session-ийг хаана. GET биш: өөр сайт
// зураг/холбоосоор хэрэглэгчийг гаргаж чадахгүй.
export async function POST(req: NextRequest): Promise<Response> {
  const env = serverEnv();
  if (!isSameOrigin(req.headers, env.APP_URL)) return new Response('Forbidden', { status: 403 });

  let target: URL = new URL('/', env.APP_URL);
  try {
    target = oidc.buildEndSessionUrl(await oidcConfig(env), {
      client_id: env.OIDC_CLIENT_ID,
      post_logout_redirect_uri: `${env.APP_URL}/`,
    });
  } catch (err) {
    // Keycloak хүрэхгүй ч local session-ийг заавал устгана.
    console.error('Keycloak logout URL үүсгэж чадсангүй:', err);
  }
  const res = NextResponse.redirect(target, 303);
  const c = clearedSessionCookie(env);
  res.cookies.set(c.name, c.value, c.options);
  res.headers.set('cache-control', 'no-store');
  return res;
}
