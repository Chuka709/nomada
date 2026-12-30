import * as oidc from 'openid-client';
import { NextResponse, type NextRequest } from 'next/server';
import { type ServerEnv, serverEnv } from '@/server/env';
import { oidcConfig } from '@/server/oidc';
import { isSameOrigin } from '@/server/same-origin';
import { clearedSessionCookie, readSession } from '@/server/session';
import { endSupportView } from '@/server/support-view';

// POST /auth/logout → session cookie-г устгаж, Keycloak-ийн SSO session-ийг хаана. GET биш: өөр сайт
// зураг/холбоосоор хэрэглэгчийг гаргаж чадахгүй.
export async function POST(req: NextRequest): Promise<Response> {
  const env = serverEnv();
  if (!isSameOrigin(req.headers, env.APP_URL)) return new Response('Forbidden', { status: 403 });

  let target: URL = new URL('/', env.APP_URL);
  const session = await readSession(env, req.cookies.get(env.realm.sessionCookie)?.value);
  if (session?.support) {
    await endSupportView(env, session);
    return leave(new URL('/support-view', env.APP_URL), env);
  }
  try {
    target = oidc.buildEndSessionUrl(await oidcConfig(env), {
      client_id: env.OIDC_CLIENT_ID,
      post_logout_redirect_uri: `${env.APP_URL}/`,
    });
  } catch (err) {
    // Keycloak хүрэхгүй ч local session-ийг заавал устгана.
    console.error('Keycloak logout URL үүсгэж чадсангүй:', err);
  }
  return leave(target, env);
}

function leave(target: URL, env: ServerEnv): Response {
  const res = NextResponse.redirect(target, 303);
  const c = clearedSessionCookie(env);
  res.cookies.set(c.name, c.value, c.options);
  res.headers.set('cache-control', 'no-store');
  return res;
}
