// Холбоосын маягт (`/export/file`) → API. Маягтаар явуулдаг нь хөтөч том файлыг өөрөө диск рүү бичнэ.
import 'server-only';
import { proxy } from './api-proxy';
import type { ServerEnv } from './env';

const MAX_FORM_BYTES = 1_000;

export async function exportFile(env: ServerEnv, req: Request, fetchFn: typeof fetch = fetch): Promise<Response> {
  const headers = new Headers({ 'content-type': 'application/json' });
  for (const h of ['origin', 'sec-fetch-site']) {
    const v = req.headers.get(h);
    if (v) headers.set(h, v);
  }
  const { response } = await proxy(
    env,
    {
      method: 'POST',
      segments: ['data-export-links', 'file'],
      search: '',
      headers,
      sessionCookie: undefined,
      anonymous: true,
      body: async () => {
        const form = Number(req.headers.get('content-length') ?? 0) > MAX_FORM_BYTES ? '' : await req.text();
        return JSON.stringify({ token: new URLSearchParams(form).get('token') ?? '' });
      },
    },
    fetchFn,
  );
  if (response.ok) return response;
  // Хугацаа яг одоо дууссан г.м.: хүнд JSON биш, хуудас нь учрыг хэлнэ.
  await response.body?.cancel();
  return new Response(null, { status: 303, headers: { location: '/export#expired', 'cache-control': 'no-store' } });
}
