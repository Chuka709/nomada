import type { NextRequest } from 'next/server';
import { finishLogin } from '@/server/auth-flow';
import { driverEnv } from '@/server/env';

// GET /m/auth/callback?code=…&state=…
export async function GET(req: NextRequest): Promise<Response> {
  const env = driverEnv();
  return env ? finishLogin(env, req) : new Response('Жолоочийн апп тохируулагдаагүй', { status: 503 });
}
