import { SCRIPTS } from '@/i18n/server';

// GET /i18n/en.js?v=<hash>: орчуулга. Хаяг нь агуулгын hash-тай тул хөтөч дахин асуухгүй.
export async function GET(req: Request, { params }: { params: Promise<{ file: string }> }): Promise<Response> {
  const { file } = await params;
  const body = file === 'en.js' ? SCRIPTS.en : file === 'ru.js' ? SCRIPTS.ru : null;
  if (body === null) return new Response(null, { status: 404 });
  return new Response(body, {
    headers: {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': new URL(req.url).searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
    },
  });
}
