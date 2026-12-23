import type { NextRequest } from 'next/server';
import { startLogin } from '@/server/auth-flow';
import { driverEnv } from '@/server/env';

// GET /m/auth/login?to=/m/home&login=99112233 — `login` нь нэвтрэх талбарыг урьдчилж бөглөнө.
export async function GET(req: NextRequest): Promise<Response> {
  const env = driverEnv();
  return env ? startLogin(env, req) : new Response('Жолоочийн апп тохируулагдаагүй', { status: 503 });
}
