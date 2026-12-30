import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { serverEnv } from '@/server/env';
import { isSameOrigin } from '@/server/same-origin';
import { sessionCookie } from '@/server/session';
import { openSupportView } from '@/server/support-view';

export const dynamic = 'force-dynamic';

const Body = z.object({ token: z.string().regex(/^spl_[A-Za-z0-9_-]{64}$/) });
const empty = (status: number): NextResponse =>
  new NextResponse(null, { status, headers: { 'cache-control': 'no-store' } });

// POST /support-view/open → 204 + session cookie. Token хаягт биш, биед.
export async function POST(req: NextRequest): Promise<Response> {
  const env = serverEnv();
  if (!isSameOrigin(req.headers, env.APP_URL)) return empty(403);
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return empty(410);
  try {
    const session = await openSupportView(env, body.data.token);
    if (session === 'gone') return empty(410);
    const res = empty(204);
    const c = await sessionCookie(env, session);
    res.cookies.set(c.name, c.value, c.options);
    return res;
  } catch (err) {
    console.error('Харах горимыг нээж чадсангүй:', err);
    return empty(502);
  }
}
