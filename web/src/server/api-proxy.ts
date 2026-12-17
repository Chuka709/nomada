// /api/v1/* → API (`API_URL/v1/*`), session-ийн access token-ийг Bearer болгож нэмнэ. Браузер token-ийг
// хэзээ ч харахгүй. Хугацаа дуусах дөхсөн token-ийг энд refresh хийж cookie-г шинэчилнэ.
import 'server-only';
import type { ServerEnv } from './env';
import { needsRefresh, refreshSession } from './oidc';
import { isSameOrigin } from './same-origin';
import { clearedSessionCookie, readSession, sessionCookie, type CookieSpec, type Session } from './session';

const SEGMENT = /^[A-Za-z0-9._~-]{1,128}$/;
const MAX_BODY_BYTES = 256 * 1024;
const PASS_HEADERS = ['content-type', 'retry-after', 'www-authenticate'];

/** `['states']` + `?limit=10` → `http://api/v1/states?limit=10`. `..`, хоосон, тусгай тэмдэгт → null. */
export function upstreamUrl(apiUrl: string, segments: readonly string[], search: string): string | null {
  if (segments.length === 0 || segments.length > 8) return null;
  if (!segments.every((s) => SEGMENT.test(s) && s !== '.' && s !== '..')) return null;
  return `${apiUrl}/v1/${segments.join('/')}${search}`;
}

const json = (status: number, code: string, message: string, cookie?: CookieSpec): ProxyResult => ({
  response: new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  }),
  cookie,
});

export interface ProxyResult {
  response: Response;
  /** Шинэчлэгдсэн эсвэл устгах session cookie. */
  cookie: CookieSpec | undefined;
}

export interface ProxyRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  segments: readonly string[];
  search: string;
  headers: Headers;
  sessionCookie: string | undefined;
  body: () => Promise<string>;
}

export async function proxy(env: ServerEnv, req: ProxyRequest, fetchFn: typeof fetch = fetch): Promise<ProxyResult> {
  if (req.method !== 'GET' && !isSameOrigin(req.headers, env.APP_URL)) {
    return json(403, 'forbidden', 'Өөр сайтаас ирсэн хүсэлт');
  }
  const url = upstreamUrl(env.API_URL, req.segments, req.search);
  if (!url) return json(404, 'not_found', 'Ийм зам алга');

  let session: Session | null = await readSession(env, req.sessionCookie);
  if (!session) return json(401, 'unauthenticated', 'Нэвтрэх шаардлагатай');

  let cookie: CookieSpec | undefined;
  if (needsRefresh(session)) {
    try {
      session = await refreshSession(env, session);
      cookie = await sessionCookie(env, session);
    } catch (err) {
      console.error('Token refresh амжилтгүй:', err);
      return json(401, 'unauthenticated', 'Session дууссан, дахин нэвтэрнэ үү', clearedSessionCookie(env));
    }
  }

  let body: string | undefined;
  if (req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT') {
    body = await req.body();
    if (new TextEncoder().encode(body).length > MAX_BODY_BYTES) return json(413, 'too_large', 'Хүсэлт хэт том');
  }

  const headers = new Headers({ authorization: `Bearer ${session.at}`, accept: 'application/json' });
  const ct = req.headers.get('content-type');
  if (body !== undefined && ct) headers.set('content-type', ct);

  let upstream: Response;
  try {
    upstream = await fetchFn(url, {
      method: req.method,
      headers,
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(env.API_TIMEOUT_MS),
      redirect: 'manual',
      cache: 'no-store',
    });
  } catch (err) {
    const timeout = err instanceof DOMException && err.name === 'TimeoutError';
    console.error(
      `API ${timeout ? 'timeout' : 'холбогдож чадсангүй'}: ${req.method} /v1/${req.segments.join('/')}`,
      err,
    );
    return timeout
      ? json(504, 'upstream_timeout', 'API хариу өгсөнгүй', cookie)
      : json(502, 'upstream_unavailable', 'API-д холбогдож чадсангүй', cookie);
  }

  const out = new Headers({ 'cache-control': 'no-store' });
  for (const h of PASS_HEADERS) {
    const v = upstream.headers.get(h);
    if (v) out.set(h, v);
  }
  return { response: new Response(upstream.body, { status: upstream.status, headers: out }), cookie };
}
