import type { NextRequest } from 'next/server';
import { startLogin } from '@/server/auth-flow';
import { serverEnv } from '@/server/env';

// GET /auth/login?to=/map
export const GET = (req: NextRequest): Promise<Response> => startLogin(serverEnv(), req);
