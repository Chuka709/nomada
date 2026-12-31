import type { NextRequest } from 'next/server';
import { serverEnv } from '@/server/env';
import { proxyRoute } from '@/server/proxy-route';

export const dynamic = 'force-dynamic';

export const POST = (req: NextRequest): Promise<Response> =>
  proxyRoute(serverEnv(), 'POST', req, ['shared-location'], true);
