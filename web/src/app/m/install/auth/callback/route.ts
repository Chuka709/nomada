import type { NextRequest } from 'next/server';
import { finishLogin } from '@/server/auth-flow';
import { installerEnv } from '@/server/env';

// GET /m/install/auth/callback?code=…&state=…
export async function GET(req: NextRequest): Promise<Response> {
  const env = installerEnv();
  return env ? finishLogin(env, req) : new Response('Суурилуулагчийн горим тохируулагдаагүй', { status: 503 });
}
