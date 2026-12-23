import { NextResponse, type NextRequest } from 'next/server';
import { installerEnv } from '@/server/env';
import { endSession } from '@/server/oidc';
import { isSameOrigin } from '@/server/same-origin';
import { clearedSessionCookie, readSession } from '@/server/session';

// POST /m/install/auth/logout → 204. Апп fetch-ээр дуудаж, өөрөө нэвтрэх дэлгэц рүү очно.
export async function POST(req: NextRequest): Promise<Response> {
  const env = installerEnv();
  if (!env) return new Response(null, { status: 503 });
  if (!isSameOrigin(req.headers, env.APP_URL)) return new Response('Forbidden', { status: 403 });
  const session = await readSession(env, req.cookies.get(env.realm.sessionCookie)?.value);
  if (session) {
    try {
      await endSession(env, session);
    } catch (err) {
      // Keycloak хүрэхгүй ч энэ төхөөрөмжийн session-ийг заавал устгана.
      console.error('Суурилуулагчийн session-ийг Keycloak-д дуусгаж чадсангүй:', err);
    }
  }
  const res = new NextResponse(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  const c = clearedSessionCookie(env);
  res.cookies.set(c.name, c.value, c.options);
  return res;
}
