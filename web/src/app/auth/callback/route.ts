import type { NextRequest } from 'next/server';
import { finishLogin } from '@/server/auth-flow';
import { serverEnv } from '@/server/env';

// GET /auth/callback?code=…&state=…
export const GET = (req: NextRequest): Promise<Response> => finishLogin(serverEnv(), req);
