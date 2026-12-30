import { describe, expect, it, vi } from 'vitest';
import { accessText, type AppAccess, inviteUrl, openAppAccess } from '@/drivers/app-access-api';
import { NextRequest } from 'next/server';
import { proxy } from '@/server/api-proxy';
import { proxyRoute } from '@/server/proxy-route';
import { driverEnv, parseServerEnv, type ServerEnv } from '@/server/env';
import { clearedSessionCookie, readSession, safeReturnTo, sessionCookie, type Session } from '@/server/session';

const staff = parseServerEnv({
  OIDC_ISSUER: 'http://localhost:8180/realms/gps',
  DRIVER_OIDC_ISSUER: 'http://localhost:8180/realms/nomada-drivers',
  SESSION_SECRET: 'test_secret_test_secret_test_secret_123',
  API_URL: 'http://api.test:3100/',
});
const driver = driverEnv(staff) as ServerEnv;
const session = (over: Partial<Session> = {}): Session => ({
  at: 'a.b.c',
  rt: 'r',
  atExp: Math.floor(Date.now() / 1000) + 300,
  sub: 'd1',
  email: '',
  ...over,
});

describe('жолоочийн тал тусдаа', () => {
  it('issuer, cookie, зам өөр; тохируулаагүй бол хаалттай', async () => {
    expect(driver).toMatchObject({ OIDC_ISSUER: staff.DRIVER_OIDC_ISSUER, OIDC_CLIENT_ID: 'nomada-driver-app' });
    const c = await sessionCookie(driver, session());
    expect(c).toMatchObject({
      name: 'nomada_driver_session',
      options: { path: '/m', httpOnly: true, maxAge: 2_592_000 },
    });
    expect(clearedSessionCookie(driver)).toMatchObject({
      name: 'nomada_driver_session',
      options: { path: '/m', maxAge: 0 },
    });
    expect(driverEnv({ ...staff, DRIVER_OIDC_ISSUER: undefined })).toBeNull();
    expect(() =>
      parseServerEnv({
        ...process.env,
        OIDC_ISSUER: 'http://localhost/x',
        SESSION_SECRET: 'x'.repeat(32),
        DRIVER_OIDC_ISSUER: 'http://idp.example.com/x',
      }),
    ).toThrow(/DRIVER_OIDC_ISSUER/);
  });

  it('cookie-г нөгөө талд нь тавихад хүчингүй', async () => {
    const d = (await sessionCookie(driver, session())).value;
    const s = (await sessionCookie(staff, session())).value;
    expect(await readSession(driver, d)).toMatchObject({ sub: 'd1' });
    expect(await readSession(staff, d)).toBeNull();
    expect(await readSession(driver, s)).toBeNull();
  });

  it('нэвтэрсний дараа зөвхөн /m/ дотор', () => {
    expect(safeReturnTo('/m/home?x=1', driver.realm)).toBe('/m/home?x=1');
    for (const to of ['/map', '/mx', '/m/../map', '//evil.com', null])
      expect(safeReturnTo(to, driver.realm)).toBe('/m/home');
    expect(safeReturnTo('/orders')).toBe('/orders');
  });

  it('холбоосын хүсэлт нэвтрэлтгүй явна, token нэмэхгүй', async () => {
    const fetchFn = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ login: 'x' })));
    const req = {
      method: 'POST' as const,
      segments: ['driver-activation'],
      search: '',
      headers: new Headers({ origin: 'http://localhost:3000', 'content-type': 'application/json' }),
      sessionCookie: (await sessionCookie(driver, session())).value,
      body: () => Promise.resolve('{}'),
    };
    expect((await proxy(driver, { ...req, anonymous: true }, fetchFn)).response.status).toBe(200);
    expect(new Headers(fetchFn.mock.calls[0]?.[1]?.headers).has('authorization')).toBe(false);
    const foreign = { ...req, anonymous: true, headers: new Headers({ origin: 'https://evil.example' }) };
    expect((await proxy(driver, foreign, fetchFn)).response.status).toBe(403);
  });

  it('Keycloak түр унасан бол session үлдэнэ', async () => {
    // 1-р порт: шууд татгалзана.
    const down = { ...driver, OIDC_ISSUER: 'http://127.0.0.1:1/realms/x' };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = await proxy(down, {
      method: 'GET',
      segments: ['my', 'profile'],
      search: '',
      headers: new Headers(),
      sessionCookie: (await sessionCookie(down, session({ atExp: 0 }))).value,
      body: () => Promise.resolve(''),
    });
    expect(r.response.status).toBe(503);
    expect(r.cookie).toBeUndefined();
  });
});

describe('аппын эрх', () => {
  const base: AppAccess = {
    status: 'active',
    login: '99112233',
    activated_at: null,
    invite_expires_at: null,
    consent_at: null,
    locked: false,
  };
  it('төлөвийн бичвэр', () => {
    expect(accessText(base).title).toBe('Идэвхтэй');
    expect(accessText({ ...base, locked: true }).title).toBe('Түр түгжигдсэн');
    expect(accessText({ ...base, locked: null }).title).toBe('Идэвхтэй');
    expect(accessText({ ...base, status: 'expired' }).title).toMatch(/дууссан/);
  });
  it('token хаягийн # ард', () => {
    const u = new URL(inviteUrl('https://app.example', 'drv_x'));
    expect(u.pathname + u.search).toBe('/m/start');
    expect(u.hash).toBe('#drv_x');
  });
  it('нэрийг өгвөл л илгээнэ', async () => {
    const f = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ login: 'a', token: 't', expires_at: '2026-12-24T00:00:00Z' }, { status: 201 })),
    );
    await openAppAccess('d', null, f);
    await openAppAccess('d', 'bat.1', f);
    expect(f.mock.calls.map((c) => c[1]?.body)).toEqual(['{}', '{"login":"bat.1"}']);
  });
});

it('апп хэлээ өөрөө илгээнэ; хуучин хувилбарын хөтчийн жагсаалт монгол болно', async () => {
  const asked: (string | null)[] = [];
  const f = vi.spyOn(globalThis, 'fetch').mockImplementation((_, init) => {
    asked.push(new Headers(init?.headers).get('accept-language'));
    return Promise.resolve(Response.json({}));
  });
  for (const lang of ['ru', 'en', 'en-US,en;q=0.9']) {
    const req = new NextRequest('http://localhost:3000/m/api/driver-invites/check', {
      headers: { 'accept-language': lang, cookie: 'nomada_lang=ru' },
    });
    await proxyRoute(driver, 'GET', req, ['driver-invites', 'check'], true);
  }
  expect(asked).toEqual(['ru', 'en', 'mn']);
  f.mockRestore();
});
