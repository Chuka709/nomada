// /api/v1/* → API (`API_URL/v1/*`), session-ийн access token-ийг Bearer болгож нэмнэ. Браузер token-ийг
// хэзээ ч харахгүй. Хугацаа дуусах дөхсөн token-ийг энд refresh хийж cookie-г шинэчилнэ.
import 'server-only';
import type { Language } from '@/i18n/t';
import type { ServerEnv } from './env';
import { isSessionGone, needsRefresh, refreshSession } from './oidc';
import { type ProxyText, proxyText } from './proxy-text';
import { isSameOrigin } from './same-origin';
import { clearedSessionCookie, readSession, sessionCookie, type CookieSpec, type Session } from './session';

const SEGMENT = /^[A-Za-z0-9._~-]{1,128}$/;
const MAX_BODY_BYTES = 256 * 1024;
/** Зураг (`image/*` бие): API-ийн хязгаартай (MAX_IMAGE_BYTES) ижил. */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** PDF, Office файл: API-ийн MAX_FILE_BYTES. */
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const PASS_HEADERS = [
  'content-type',
  'retry-after',
  'www-authenticate',
  'x-content-type-options',
  'content-security-policy',
  // Төлөв кэшээс үү, нөөцөөс үү (`/v1/states*`): чимээгүй машины хуудас анхааруулна.
  'x-state-source',
  'content-disposition',
];
/** Тайлан, нэхэмжлэлийн файл (≤ хэдэн арван МБ): хугацаа нь биеийг дамжуулж дуустал тооцогдоно, удаан холболтод 10 секунд хүрэхгүй. */
const FILE_TIMEOUT_MS = 120_000;
/** Байгууллагын бүх өгөгдөл: хэдэн ГБ. Толгой ирсний дараа удаан холболтод цагаар үргэлжилж болно. */
const EXPORT_TIMEOUT_MS = 12 * 3_600_000;
const isExport = (s: readonly string[]): boolean =>
  (s[0] === 'data-exports' && s[2] === 'file') || (s[0] === 'data-export-links' && s[1] === 'file');
const isFile = (s: readonly string[]): boolean =>
  (s.length === 4 && s[0] === 'reports' && (s[3] === 'file' || s[3] === 'map')) ||
  (s.at(-1) === 'file' && (s.at(-3) === 'invoices' || s.at(-3) === 'messages')) ||
  (s[0] === 'unit-documents' && s[2] === 'files');
export const isImage = (contentType: string | null): boolean => /^image\//i.test(contentType ?? '');
export const isDocument = (contentType: string | null): boolean =>
  /^application\/(pdf|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet))(;|$)/i.test(
    contentType ?? '',
  );

/** `['states']` + `?limit=10` → `http://api/v1/states?limit=10`. `..`, хоосон, тусгай тэмдэгт → null. */
export function upstreamUrl(apiUrl: string, segments: readonly string[], search: string): string | null {
  if (segments.length === 0 || segments.length > 8) return null;
  if (!segments.every((s) => SEGMENT.test(s) && s !== '.' && s !== '..')) return null;
  return `${apiUrl}/v1/${segments.join('/')}${search}`;
}

const json = (status: number, code: string, message: string, cookie?: CookieSpec): ProxyResult => ({
  response: new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
    },
  }),
  cookie,
});

export interface ProxyResult {
  response: Response;
  /** Шинэчлэгдсэн эсвэл устгах session cookie. */
  cookie: CookieSpec | undefined;
  /** Байгууллага нь шинэ хувилбарыг эрт авах эсэх (ADR-0041). API хариу өгөөгүй, нэвтрээгүй бол мэдэхгүй. */
  early?: boolean;
}

export interface ProxyRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  segments: readonly string[];
  search: string;
  headers: Headers;
  sessionCookie: string | undefined;
  /** Нэвтрэлтгүй endpoint (жолоочийн холбоос): token нэмэхгүй. */
  anonymous?: boolean;
  /** Алдааны бичвэрийн хэл (ADR-0033); байхгүй бол монгол. */
  language?: Language;
  /** Зураг, баримт бол байт, бусад нь текст. */
  body: () => Promise<string | ArrayBuffer>;
}

export async function proxy(env: ServerEnv, req: ProxyRequest, fetchFn: typeof fetch = fetch): Promise<ProxyResult> {
  const text = (key: ProxyText): string => proxyText(key, req.language);
  if (req.method !== 'GET' && !isSameOrigin(req.headers, env.APP_URL)) {
    return json(403, 'forbidden', text('foreign'));
  }
  const url = upstreamUrl(env.API_URL, req.segments, req.search);
  if (!url) return json(404, 'not_found', text('no_path'));

  let session: Session | null = req.anonymous ? null : await readSession(env, req.sessionCookie);
  if (!session && !req.anonymous) return json(401, 'unauthenticated', text('sign_in'));

  let cookie: CookieSpec | undefined;
  if (session && needsRefresh(session)) {
    try {
      session = await refreshSession(env, session);
      cookie = await sessionCookie(env, session);
    } catch (err) {
      console.error('Token refresh амжилтгүй:', err);
      // Keycloak түр унасан: нэвтрэлт хэвээр, дараагийн хүсэлтэд дахин оролдоно.
      if (!isSessionGone(err)) return json(503, 'auth_unavailable', text('auth_down'));
      return json(401, 'unauthenticated', text('session_over'), clearedSessionCookie(env));
    }
  }

  const ct = req.headers.get('content-type');
  let body: string | ArrayBuffer | undefined;
  if (req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT') {
    const max = isImage(ct) ? MAX_IMAGE_BYTES : isDocument(ct) ? MAX_FILE_BYTES : MAX_BODY_BYTES;
    // Мэдэгдсэн хэмжээ нь их бол биеийг уншихгүй.
    if (Number(req.headers.get('content-length') ?? 0) > max) return json(413, 'too_large', text('too_large'));
    body = await req.body();
    const size = typeof body === 'string' ? new TextEncoder().encode(body).length : body.byteLength;
    if (size > max) return json(413, 'too_large', text('too_large'));
  }

  const headers = new Headers({ accept: 'application/json' });
  // Хөтчийнх биш, хэрэглэгчийн сонгосон хэл.
  if (req.language) headers.set('accept-language', req.language);
  if (session) headers.set('authorization', `Bearer ${session.at}`);
  if (body !== undefined && ct) headers.set('content-type', ct);
  const name = req.headers.get('x-file-name');
  if (name) headers.set('x-file-name', name);
  // Жолооч, суурилуулагчийн аппын хувилбар (ADR-0037).
  const version = req.headers.get('x-app-version');
  if (version && /^\d{1,6}$/.test(version)) headers.set('x-app-version', version);

  const whole = isExport(req.segments);
  const opening = new AbortController();
  const timer = whole
    ? setTimeout(() => {
        opening.abort(new DOMException('timeout', 'TimeoutError'));
      }, FILE_TIMEOUT_MS)
    : undefined;
  let upstream: Response;
  try {
    upstream = await fetchFn(url, {
      method: req.method,
      headers,
      ...(body === undefined ? {} : { body }),
      signal: whole
        ? AbortSignal.any([opening.signal, AbortSignal.timeout(EXPORT_TIMEOUT_MS)])
        : AbortSignal.timeout(isFile(req.segments) ? FILE_TIMEOUT_MS : env.API_TIMEOUT_MS),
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
      ? json(504, 'upstream_timeout', text('timeout'), cookie)
      : json(502, 'upstream_unavailable', text('unreachable'), cookie);
  } finally {
    clearTimeout(timer);
  }

  const ring = upstream.headers.get('x-nomada-ring');
  const out = new Headers({ 'cache-control': 'no-store' });
  for (const h of PASS_HEADERS) {
    const v = upstream.headers.get(h);
    if (v) out.set(h, v);
  }
  // Зургийн файл өөрчлөгддөггүй: API-ийн зөвшөөрсөн хувийн кэшийг л дамжуулна, бусад хариу кэшлэгдэхгүй.
  const cache = upstream.headers.get('cache-control');
  if (upstream.ok && isImage(upstream.headers.get('content-type')) && cache?.startsWith('private')) {
    out.set('cache-control', cache);
  }
  return {
    response: new Response(upstream.body, {
      status: upstream.status,
      headers: out,
    }),
    cookie,
    ...(ring === null ? {} : { early: ring === 'early' }),
  };
}
