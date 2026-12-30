// Next-ийн хүсэлт ↔ `proxy()`: ажилтны (`/api/v1/*`) ба жолоочийн (`/m/api/*`) route хоёул үүнийг ашиглана.
import 'server-only';
import { NextResponse, type NextRequest } from 'next/server';
import { LANG_COOKIE, parseLanguage } from '@/i18n/t';
import { isDocument, isImage, proxy, type ProxyRequest } from './api-proxy';
import { isSecureApp, type ServerEnv } from './env';

/** Чиглүүлэгч (release/) үүгээр хувилбар сонгоно. Нууц биш, эрх олгодоггүй. */
export const RING_COOKIE = 'nomada_ring';
const RING_MAX_AGE_SEC = 400 * 86_400;

export async function proxyRoute(
  env: ServerEnv,
  method: ProxyRequest['method'],
  req: NextRequest,
  segments: string[],
  anonymous = false,
): Promise<Response> {
  const r = await proxy(env, {
    method,
    segments,
    search: req.nextUrl.search,
    headers: req.headers,
    sessionCookie: req.cookies.get(env.realm.sessionCookie)?.value,
    anonymous,
    // Админ вэб зөвхөн монгол. Апп хэлээ өөрөө илгээнэ (ADR-0034); хуучин хувилбарынх нь хөтчийн жагсаалт ирдэг тул монгол болно.
    ...(env.realm.tenantless
      ? {}
      : {
          language: parseLanguage(
            env.realm.kind === 'staff'
              ? req.cookies.get(LANG_COOKIE)?.value
              : (req.headers.get('accept-language') ?? undefined),
          ),
        }),
    body: () => {
      const type = req.headers.get('content-type');
      return isImage(type) || isDocument(type) ? req.arrayBuffer() : req.text();
    },
  });
  // Зөвхөн ажилтны вэб: апп, админ вэбд API энэ толгойг өгдөггүй.
  const ring =
    env.realm.kind === 'staff' && !env.realm.tenantless && r.early !== undefined
      ? r.early !== (req.cookies.get(RING_COOKIE)?.value === 'early')
      : false;
  if (!r.cookie && !ring) return r.response;
  const res = new NextResponse(r.response.body, { status: r.response.status, headers: r.response.headers });
  if (r.cookie) res.cookies.set(r.cookie.name, r.cookie.value, r.cookie.options);
  if (ring) {
    res.cookies.set(RING_COOKIE, r.early ? 'early' : '', {
      httpOnly: true,
      secure: isSecureApp(env),
      sameSite: 'lax',
      path: '/',
      maxAge: r.early ? RING_MAX_AGE_SEC : 0,
    });
  }
  return res;
}
