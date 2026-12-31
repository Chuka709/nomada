// Нэвтрэлт дуусаагүй үед: өөрөө нэг удаа дахин эхэлнэ, дараа нь ойлгомжтой хуудас.
import { NextRequest } from 'next/server';
import * as oidc from 'openid-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { finishLogin, startLogin } from '@/server/auth-flow';
import type { ServerEnv } from '@/server/env';
import { DRIVER, STAFF } from '@/server/env';

const kc = vi.hoisted(() => ({ down: false, exchange: undefined as Error | undefined }));
vi.mock('openid-client', async (original) => ({
  ...(await original<typeof oidc>()),
  authorizationCodeGrant: () => Promise.reject(kc.exchange ?? new Error('дуудагдах ёсгүй')),
}));
vi.mock('@/server/oidc', () => ({
  callbackUrl: () => 'http://web/auth/callback',
  sessionFromTokens: () => ({}),
  oidcConfig: () =>
    kc.down
      ? Promise.reject(new Error('унасан'))
      : Promise.resolve(
          new oidc.Configuration({ issuer: 'https://kc', authorization_endpoint: 'https://kc/auth' }, 'gps-web'),
        ),
}));

const env = { APP_URL: 'http://web', SESSION_SECRET: 's'.repeat(43), realm: STAFF } as ServerEnv;
const driver = { ...env, realm: DRIVER } as ServerEnv;
const goes = (r: Response): string => (r.headers.get('location') ?? '').replace('http://web', '');
const start = async (path: string) => {
  const res = await startLogin(env, new NextRequest(`http://web${path}`));
  return {
    state: new URL(res.headers.get('location') ?? '').searchParams.get('state') ?? '',
    cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
  };
};
const back = (query: string, cookie = '', e = env) =>
  finishLogin(e, new NextRequest(`http://web/auth/callback?${query}`, { headers: { cookie } }));

beforeEach(() => {
  Object.assign(kc, { down: false, exchange: undefined });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('нэвтрэлт дуусаагүй', () => {
  it('түр cookie байхгүй (хуучин таб): нэг удаа өөрөө эхэлнэ, cookie хаалттай бол эргэлдэхгүй', async () => {
    const first = await back('code=x&state=old');
    expect(first.status).toBe(303);
    expect(goes(first)).toBe('/auth/login?again=1');
    const second = await start(goes(first));
    expect(goes(await back(`code=x&state=${second.state}`))).toBe('/auth/failed');
  });

  it('хоёр таб, цуцалсан, хуучирсан код: очих хуудсаа санана', async () => {
    const { state, cookie } = await start('/auth/login?to=/units');
    const again = '/auth/login?again=1&to=%2Funits';
    expect(goes(await back('code=x&state=other', cookie))).toBe(again);
    expect(goes(await back(`error=temporarily_unavailable&state=${state}`, cookie))).toBe(again);
    kc.exchange = new oidc.ResponseBodyError('invalid_grant', {
      cause: { error: 'invalid_grant' },
      response: new Response(null, { status: 400 }),
    });
    expect(goes(await back(`code=x&state=${state}`, cookie))).toBe(again);
    kc.exchange = new Error('сүлжээ');
    expect(goes(await back(`code=x&state=${state}`, cookie))).toBe('/auth/failed?to=%2Funits');
  });

  it('Keycloak унасан: хуудсаар хэлнэ, гадны хаяг руу буцаахгүй; жолооч аппын дэлгэцдээ', async () => {
    kc.down = true;
    const login = (to: string, e = env) => startLogin(e, new NextRequest(`http://web/auth/login?to=${to}`));
    expect(goes(await login('/units'))).toBe('/auth/failed?reason=server&to=%2Funits');
    expect(goes(await login('//evil.example'))).toBe('/auth/failed?reason=server&to=%2Ftoday');
    expect(goes(await login('/m/home', driver))).toBe('/m/login?failed=1');
    expect(goes(await back('code=x&state=old', '', driver))).toBe('/m/login?failed=1');
  });
});
