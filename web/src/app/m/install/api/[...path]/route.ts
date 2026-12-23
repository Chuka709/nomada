import type { NextRequest } from 'next/server';
import type { ProxyRequest } from '@/server/api-proxy';
import { installerEnv } from '@/server/env';
import { proxyRoute } from '@/server/proxy-route';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ path: string[] }> };

const json = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } }, { status, headers: { 'cache-control': 'no-store' } });

// `/m/install/api/install/*` — нэвтэрсэн суурилуулагч; `/m/install/api/installer-activation*` — холбоосоор, нэвтрэлтгүй. Бусад зам API-д ч хүрэхгүй.
async function handle(method: ProxyRequest['method'], req: NextRequest, ctx: Ctx): Promise<Response> {
  const env = installerEnv();
  if (!env) return json(503, 'installer_app_off', 'Суурилуулагчийн горим тохируулагдаагүй');
  const { path } = await ctx.params;
  const anonymous = path[0] === 'installer-activation';
  if (!anonymous && path[0] !== 'install') return json(404, 'not_found', 'Ийм зам алга');
  return proxyRoute(env, method, req, path, anonymous);
}

export const GET = (req: NextRequest, ctx: Ctx): Promise<Response> => handle('GET', req, ctx);
export const POST = (req: NextRequest, ctx: Ctx): Promise<Response> => handle('POST', req, ctx);
export const PATCH = (req: NextRequest, ctx: Ctx): Promise<Response> => handle('PATCH', req, ctx);
export const PUT = (req: NextRequest, ctx: Ctx): Promise<Response> => handle('PUT', req, ctx);
export const DELETE = (req: NextRequest, ctx: Ctx): Promise<Response> => handle('DELETE', req, ctx);
