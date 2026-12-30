import type { NextRequest, NextResponse } from 'next/server';
import { MAP_BASE } from '@/map/map-base';
import { withCsp } from '@/server/csp';
import { serverEnv } from '@/server/env';

export function proxy(req: NextRequest): NextResponse {
  const env = serverEnv();
  return withCsp(req, {
    connect: [new URL(MAP_BASE).origin, env.REALTIME_ORIGIN],
    form: [new URL(env.OIDC_ISSUER).origin],
    dev: process.env.NODE_ENV !== 'production',
  });
}

// `/api/`: файл, зураг API-ийн өөрийн хатуу бодлоготой. `/m/`: `next.config.ts`. Бусад нь хуудас биш файл.
export const config = { matcher: '/((?!api/|m/|_next/static/|fonts/|i18n/).*)' };
