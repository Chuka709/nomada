import { NextResponse, type NextRequest } from 'next/server';
import { isImage, proxy, type ProxyResult } from '@/server/api-proxy';
import { serverEnv } from '@/server/env';
import { SESSION_COOKIE } from '@/server/session';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ path: string[] }> };

async function handle(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  req: NextRequest,
  ctx: Ctx,
): Promise<Response> {
  const { path } = await ctx.params;
  const r: ProxyResult = await proxy(serverEnv(), {
    method,
    segments: path,
    search: req.nextUrl.search,
    headers: req.headers,
    sessionCookie: req.cookies.get(SESSION_COOKIE)?.value,
    body: () => (isImage(req.headers.get('content-type')) ? req.arrayBuffer() : req.text()),
  });
  if (!r.cookie) return r.response;
  const res = new NextResponse(r.response.body, { status: r.response.status, headers: r.response.headers });
  res.cookies.set(r.cookie.name, r.cookie.value, r.cookie.options);
  return res;
}

export const GET = (req: NextRequest, ctx: Ctx): Promise<Response> => handle('GET', req, ctx);
export const POST = (req: NextRequest, ctx: Ctx): Promise<Response> => handle('POST', req, ctx);
export const PATCH = (req: NextRequest, ctx: Ctx): Promise<Response> => handle('PATCH', req, ctx);
export const PUT = (req: NextRequest, ctx: Ctx): Promise<Response> => handle('PUT', req, ctx);
export const DELETE = (req: NextRequest, ctx: Ctx): Promise<Response> => handle('DELETE', req, ctx);
