// Next-ийн хүсэлт ↔ `proxy()`: ажилтны (`/api/v1/*`) ба жолоочийн (`/m/api/*`) route хоёул үүнийг ашиглана.
import 'server-only';
import { NextResponse, type NextRequest } from 'next/server';
import { LANG_COOKIE, parseLanguage } from '@/i18n/t';
import { isDocument, isImage, proxy, type ProxyRequest } from './api-proxy';
import type { ServerEnv } from './env';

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
  if (!r.cookie) return r.response;
  const res = new NextResponse(r.response.body, { status: r.response.status, headers: r.response.headers });
  res.cookies.set(r.cookie.name, r.cookie.value, r.cookie.options);
  return res;
}
