import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';
import { proxy, upstreamUrl, type ProxyRequest } from '@/server/api-proxy';
import { parseServerEnv } from '@/server/env';
import { proxyRoute } from '@/server/proxy-route';
import { sessionCookie, type Session } from '@/server/session';

const env = parseServerEnv({
  OIDC_ISSUER: 'http://localhost:8180/realms/gps',
  SESSION_SECRET: 'test_secret_test_secret_test_secret_123',
  API_URL: 'http://api.test:3100/',
});
const session = (): Session => ({
  at: 'access.token.value',
  rt: 'refresh.token.value',
  atExp: Math.floor(Date.now() / 1000) + 300,
  sub: 'u1',
  email: 'owner@small.demo.local',
});

describe('API proxy', () => {
  it('зөвхөн энгийн замын хэсэг', () => {
    expect(upstreamUrl('http://api', ['states'], '?limit=5')).toBe('http://api/v1/states?limit=5');
    expect(upstreamUrl('http://api', ['..', 'healthz'], '')).toBeNull();
    expect(upstreamUrl('http://api', ['a%2Fb'], '')).toBeNull();
    expect(upstreamUrl('http://api', [], '')).toBeNull();
  });

  const req = async (over: Partial<ProxyRequest> = {}): Promise<ProxyRequest> => ({
    method: 'GET',
    segments: ['states'],
    search: '?limit=2',
    headers: new Headers(),
    sessionCookie: (await sessionCookie(env, session())).value,
    body: () => Promise.resolve(''),
    ...over,
  });

  it('Bearer token нэмж дамжуулна, статус ба content-type хэвээр', async () => {
    const fetchFn = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response('{"data":[]}', {
          status: 200,
          headers: { 'content-type': 'application/json', 'x-internal': '1' },
        }),
      ),
    );
    const r = await proxy(env, await req(), fetchFn);
    expect(r.response.status).toBe(200);
    expect(r.response.headers.get('x-internal')).toBeNull();
    expect(await r.response.text()).toBe('{"data":[]}');
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('http://api.test:3100/v1/states?limit=2');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer access.token.value');
    expect(r.cookie).toBeUndefined();
  });

  it('сонгосон хэлийг дамжуулна, хөтчийнхийг үгүй; өөрийн алдаа ч тэр хэлээр', async () => {
    const fetchFn = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({})));
    const sent = async (over: Partial<ProxyRequest>): Promise<string | null> => {
      await proxy(env, await req({ headers: new Headers({ 'accept-language': 'de' }), ...over }), fetchFn);
      return new Headers(fetchFn.mock.lastCall?.[1]?.headers).get('accept-language');
    };
    expect([await sent({ language: 'ru' }), await sent({})]).toEqual(['ru', null]);
    const said = async (over: Partial<ProxyRequest>): Promise<unknown> =>
      (await proxy(env, await req({ sessionCookie: undefined, ...over }), fetchFn)).response.json();
    expect(await said({ language: 'en' })).toEqual({
      error: { code: 'unauthenticated', message: 'You need to sign in' },
    });
    expect(await said({})).toEqual({ error: { code: 'unauthenticated', message: 'Нэвтрэх шаардлагатай' } });
  });

  it('аппын хувилбарыг дамжуулна (ADR-0037), тоо биш утгыг үгүй', async () => {
    const fetchFn = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({}, { status: 426 })));
    const sent = async (v: string): Promise<string | null> => {
      const r = await proxy(env, await req({ headers: new Headers({ 'x-app-version': v }) }), fetchFn);
      expect(r.response.status).toBe(426);
      return new Headers(fetchFn.mock.lastCall?.[1]?.headers).get('x-app-version');
    };
    expect([await sent('12'), await sent('1.2')]).toEqual(['12', null]);
  });

  it('төлөвийн эх сурвалжийг дамжуулна', async () => {
    const fetchFn = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ data: [] }, { headers: { 'x-state-source': 'clickhouse' } })),
    );
    const r = await proxy(env, await req(), fetchFn);
    expect(r.response.headers.get('x-state-source')).toBe('clickhouse');
  });

  it('session-гүй → 401, API руу очихгүй', async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const r = await proxy(env, await req({ sessionCookie: undefined }), fetchFn);
    expect(r.response.status).toBe(401);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('өөр сайтаас POST → 403', async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const headers = new Headers({ origin: 'https://evil.example' });
    const r = await proxy(env, await req({ method: 'POST', headers }), fetchFn);
    expect(r.response.status).toBe(403);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('DELETE: өөр сайтаас → 403, ижил сайтаас → body-гүй дамжуулна', async () => {
    const fetchFn = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 204 })));
    const evil = new Headers({ origin: 'https://evil.example' });
    const segments = ['units', 'u1', 'commands', 'c1'];
    expect((await proxy(env, await req({ method: 'DELETE', segments, headers: evil }), fetchFn)).response.status).toBe(
      403,
    );
    expect(fetchFn).not.toHaveBeenCalled();

    const same = new Headers({ origin: new URL(env.APP_URL).origin });
    const r = await proxy(env, await req({ method: 'DELETE', segments, search: '', headers: same }), fetchFn);
    expect(r.response.status).toBe(204);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('http://api.test:3100/v1/units/u1/commands/c1');
    expect(init?.method).toBe('DELETE');
    expect(init?.body).toBeUndefined();
  });

  it.each(['PATCH', 'PUT'] as const)(
    '%s: өөр сайтаас → 403, ижил сайтаас → body, content-type-тэй дамжуулна',
    async (method) => {
      const fetchFn = vi.fn<typeof fetch>(() => Promise.resolve(new Response('{}', { status: 200 })));
      const segments = ['units', 'u1'];
      const body = () => Promise.resolve('{"name":"x"}');
      const evil = new Headers({ origin: 'https://evil.example', 'content-type': 'application/json' });
      expect((await proxy(env, await req({ method, segments, headers: evil, body }), fetchFn)).response.status).toBe(
        403,
      );
      expect(fetchFn).not.toHaveBeenCalled();

      const same = new Headers({ origin: new URL(env.APP_URL).origin, 'content-type': 'application/json' });
      await proxy(env, await req({ method, segments, search: '', headers: same, body }), fetchFn);
      const [url, init] = fetchFn.mock.calls[0] ?? [];
      expect(url).toBe('http://api.test:3100/v1/units/u1');
      expect(init?.method).toBe(method);
      expect(init?.body).toBe('{"name":"x"}');
      expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    },
  );

  it('зураг: байтаар дамжуулна, хувийн кэш ба хамгаалалтын header хэвээр; JSON-д том хязгаар үйлчлэхгүй', async () => {
    const headers = {
      'content-type': 'image/jpeg',
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
    };
    const fetchFn = vi.fn<typeof fetch>(() => Promise.resolve(new Response('x', { status: 200, headers })));
    const got = await proxy(env, await req({ segments: ['places', 'p', 'photos', 'x'] }), fetchFn);
    expect(Object.fromEntries(got.response.headers)).toEqual(headers);

    const origin = new URL(env.APP_URL).origin;
    const post = (type: string, body: string | ArrayBuffer) =>
      req({
        method: 'POST',
        headers: new Headers({ origin, 'content-type': type }),
        body: () => Promise.resolve(body),
      });
    const bytes = new Uint8Array(1024 * 1024).buffer;
    expect((await proxy(env, await post('image/jpeg', bytes), fetchFn)).response.status).toBe(200);
    expect(fetchFn.mock.calls.at(-1)?.[1]?.body).toBe(bytes);
    const tooBig = new Uint8Array(5 * 1024 * 1024 + 1).buffer;
    expect((await proxy(env, await post('image/jpeg', tooBig), fetchFn)).response.status).toBe(413);
    expect((await proxy(env, await post('application/json', 'x'.repeat(300_000)), fetchFn)).response.status).toBe(413);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('API хариу өгөхгүй → 504, холбогдохгүй → 502', async () => {
    const slow: typeof fetch = (_u, init) =>
      new Promise((_r, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason as Error);
        });
      });
    const fast = { ...env, API_TIMEOUT_MS: 50 };
    expect((await proxy(fast, await req(), slow)).response.status).toBe(504);
    const down: typeof fetch = () => Promise.reject(new TypeError('fetch failed'));
    expect((await proxy(env, await req(), down)).response.status).toBe(502);
  });

  it('PDF: байтаар дамжина, 10 МБ хүртэл; татах толгойг хэвээр, кэшлэхгүй', async () => {
    const fetchFn = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response('%PDF-', {
          headers: {
            'content-type': 'application/pdf',
            'content-disposition': 'attachment',
            'cache-control': 'private, max-age=3600',
          },
        }),
      ),
    );
    const post = async (bytes: number, type = 'application/pdf') =>
      proxy(
        env,
        await req({
          method: 'POST',
          segments: ['unit-documents', 'd', 'files'],
          headers: new Headers({
            'content-type': type,
            origin: env.APP_URL,
            'sec-fetch-site': 'same-origin',
          }),
          body: () => Promise.resolve(new ArrayBuffer(bytes)),
        }),
        fetchFn,
      );
    const r = await post(6 * 1024 * 1024);
    expect(r.response.status).toBe(200);
    expect(r.response.headers.get('content-disposition')).toBe('attachment');
    expect(r.response.headers.get('cache-control')).toBe('no-store');
    expect((await post(10 * 1024 * 1024 + 1)).response.status).toBe(413);
    expect((await post(300 * 1024, 'application/json')).response.status).toBe(413);
  });
});

describe('хувилбарын цагираг (ADR-0041)', () => {
  const asked = async (ring: string | null, cookie = '', target = env): Promise<string | null> => {
    const f = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { headers: ring ? { 'x-nomada-ring': ring } : {} }));
    const s = await sessionCookie(env, session());
    const req = new NextRequest('http://localhost:3000/api/v1/states', {
      headers: { cookie: `${s.name}=${s.value}; ${cookie}` },
    });
    const res = await proxyRoute(target, 'GET', req, ['states']);
    f.mockRestore();
    expect(res.headers.get('x-nomada-ring')).toBeNull();
    return res.headers.get('set-cookie');
  };

  it('байгууллагын тохиргоо өөрчлөгдөхөд л cookie тавьж, арилгана', async () => {
    expect(await asked('early')).toMatch(/^nomada_ring=early; Path=\/; .*HttpOnly; SameSite=lax/i);
    expect(await asked('early', 'nomada_ring=early')).toBeNull();
    expect(await asked('stable', 'nomada_ring=early')).toMatch(/^nomada_ring=; Path=\/; .*Max-Age=0/i);
    expect(await asked('stable')).toBeNull();
  });

  it('API хэлээгүй (хуучин хувилбар, саатал) бол хөндөхгүй; админ вэбд хэзээ ч тавихгүй', async () => {
    expect(await asked(null, 'nomada_ring=early')).toBeNull();
    expect(await asked('early', '', { ...env, realm: { ...env.realm, tenantless: true } })).toBeNull();
  });
});
