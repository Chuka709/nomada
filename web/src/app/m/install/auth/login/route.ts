import type { NextRequest } from 'next/server';
import { startLogin } from '@/server/auth-flow';
import { installerEnv } from '@/server/env';

// GET /m/install/auth/login?to=/m/install/jobs&login=99112233 — `login` нь нэвтрэх талбарыг урьдчилж бөглөнө.
export async function GET(req: NextRequest): Promise<Response> {
  const env = installerEnv();
  return env ? startLogin(env, req) : new Response('Суурилуулагчийн горим тохируулагдаагүй', { status: 503 });
}
