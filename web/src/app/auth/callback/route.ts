import * as oidc from 'openid-client';
import { NextResponse, type NextRequest } from 'next/server';
import { serverEnv } from '@/server/env';
import { oidcConfig, sessionFromTokens } from '@/server/oidc';
import { AUTH_TX_COOKIE, clearedAuthTxCookie, readAuthTx, sessionCookie } from '@/server/session';

const text = (status: number, body: string): Response =>
  new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });

// GET /auth/callback?code=…&state=… → token солилцоо → session cookie → буцах хаяг руу.
export async function GET(req: NextRequest): Promise<Response> {
  const env = serverEnv();
  const tx = await readAuthTx(env, req.cookies.get(AUTH_TX_COOKIE)?.value);
  if (!tx) return text(400, 'Нэвтрэлтийн хугацаа дууссан эсвэл буруу хүсэлт. /auth/login-оос дахин эхлүүлнэ үү.');

  // Proxy-гийн ард `req.url` дотоод хаяг байж болох тул APP_URL дээр сэргээнэ (redirect_uri-тай яг таарна).
  const current = new URL(req.nextUrl.pathname + req.nextUrl.search, env.APP_URL);
  let session;
  try {
    const tokens = await oidc.authorizationCodeGrant(await oidcConfig(env), current, {
      pkceCodeVerifier: tx.verifier,
      expectedState: tx.state,
      expectedNonce: tx.nonce,
      idTokenExpected: true,
    });
    session = sessionFromTokens(tokens);
  } catch (err) {
    console.error('Нэвтрэлт амжилтгүй:', err);
    return text(401, 'Нэвтрэлт амжилтгүй боллоо. /auth/login-оос дахин оролдоно уу.');
  }

  const res = NextResponse.redirect(new URL(tx.returnTo, env.APP_URL), 303);
  const s = await sessionCookie(env, session);
  const cleared = clearedAuthTxCookie(env);
  res.cookies.set(s.name, s.value, s.options);
  res.cookies.set(cleared.name, cleared.value, cleared.options);
  res.headers.set('cache-control', 'no-store');
  return res;
}
