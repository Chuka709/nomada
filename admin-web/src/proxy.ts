import type { NextRequest, NextResponse } from 'next/server';
import { withCsp } from '@/server/csp';
import { serverEnv } from '@/server/env';

export const proxy = (req: NextRequest): NextResponse =>
  withCsp(req, { form: [new URL(serverEnv().OIDC_ISSUER).origin], dev: process.env.NODE_ENV !== 'production' });

// `/api/`: файл, зураг API-ийн өөрийн хатуу бодлоготой.
export const config = { matcher: '/((?!api/|_next/static/|fonts/).*)' };
