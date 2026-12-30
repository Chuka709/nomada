import { NextResponse, type NextRequest } from 'next/server';
import { startLogin } from '@/server/auth-flow';
import { serverEnv } from '@/server/env';
import { clearedSessionCookie, readSession } from '@/server/session';
import { endSupportView } from '@/server/support-view';

// GET /auth/login?to=/map
export async function GET(req: NextRequest): Promise<Response> {
  const env = serverEnv();
  // Дэмжлэгийн харах горимын цаг дууссан: ажилтанд харилцагчийн нэвтрэх хуудас биш, учрыг нь хэлнэ.
  const session = await readSession(env, req.cookies.get(env.realm.sessionCookie)?.value);
  if (!session?.support) return startLogin(env, req);
  await endSupportView(env, session);
  const res = NextResponse.redirect(new URL('/support-view', env.APP_URL), 302);
  const c = clearedSessionCookie(env);
  res.cookies.set(c.name, c.value, c.options);
  return res;
}
