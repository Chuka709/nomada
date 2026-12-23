import type { NextRequest } from 'next/server';
import type { ProxyRequest } from '@/server/api-proxy';
import { serverEnv } from '@/server/env';
import { proxyRoute } from '@/server/proxy-route';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ path: string[] }> };

const handle = async (method: ProxyRequest['method'], req: NextRequest, ctx: Ctx): Promise<Response> =>
  proxyRoute(serverEnv(), method, req, (await ctx.params).path);

export const GET = (req: NextRequest, ctx: Ctx): Promise<Response> => handle('GET', req, ctx);
export const POST = (req: NextRequest, ctx: Ctx): Promise<Response> => handle('POST', req, ctx);
export const PATCH = (req: NextRequest, ctx: Ctx): Promise<Response> => handle('PATCH', req, ctx);
export const PUT = (req: NextRequest, ctx: Ctx): Promise<Response> => handle('PUT', req, ctx);
export const DELETE = (req: NextRequest, ctx: Ctx): Promise<Response> => handle('DELETE', req, ctx);
