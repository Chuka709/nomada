import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseServerEnv, STAFF } from '@/server/env';
import { seal, unseal } from '@/server/seal';
import { needsRefresh } from '@/server/oidc';
import { readAuthTx, readSession, safeReturnTo, sessionCookie, type Session } from '@/server/session';

const env = parseServerEnv({
  OIDC_ISSUER: 'http://localhost:8180/realms/gps',
  SESSION_SECRET: 'test_secret_test_secret_test_secret_123',
  API_URL: 'http://api.test:3100/',
});
const session = (over: Partial<Session> = {}): Session => ({
  at: 'access.token.value',
  rt: 'refresh.token.value',
  atExp: Math.floor(Date.now() / 1000) + 300,
  sub: 'u1',
  email: 'owner@small.demo.local',
  ...over,
});

describe('server env', () => {
  it('анхдагч утга, төгсгөлийн / хасна', () => {
    expect(env.API_URL).toBe('http://api.test:3100');
    expect(env.APP_URL).toBe('http://localhost:3000');
    expect(env.OIDC_CLIENT_ID).toBe('gps-web');
  });

  it('богино нууц, http гадаад issuer → алдаа', () => {
    expect(() => parseServerEnv({ OIDC_ISSUER: 'http://localhost:8180/realms/gps', SESSION_SECRET: 'short' })).toThrow(
      /SESSION_SECRET/,
    );
    expect(() =>
      parseServerEnv({ OIDC_ISSUER: 'http://idp.example.com/realms/gps', SESSION_SECRET: 'x'.repeat(32) }),
    ).toThrow(/OIDC_ISSUER/);
  });
});

describe('seal / session cookie', () => {
  it('буцааж уншина; өөр зорилго, өөр түлхүүр, эвдэрсэн бол null', async () => {
    const t = await seal({ a: 1 }, 'session', 60, env.SESSION_SECRET);
    expect(await unseal(t, 'session', env.SESSION_SECRET)).toMatchObject({ a: 1 });
    expect(await unseal(t, 'auth-tx', env.SESSION_SECRET)).toBeNull();
    expect(await unseal(t, 'session', 'other_secret_other_secret_other_secret')).toBeNull();
    // Шалгах хэсгийн эхний тэмдэгтийг заавал өөр болгоно: тогтмол төгсгөл тавибал хааяа анхныхтайгаа таарна.
    const tag = t.lastIndexOf('.') + 1;
    const broken = `${t.slice(0, tag)}${t[tag] === 'A' ? 'B' : 'A'}${t.slice(tag + 1)}`;
    expect(await unseal(broken, 'session', env.SESSION_SECRET)).toBeNull();
    expect(await unseal(undefined, 'session', env.SESSION_SECRET)).toBeNull();
  });

  it('session cookie: HttpOnly, SameSite=Lax, local http-д Secure биш; token нь задгай харагдахгүй', async () => {
    const c = await sessionCookie(env, session());
    expect(c.options).toMatchObject({ httpOnly: true, sameSite: 'lax', secure: false, path: '/' });
    expect(c.value).not.toContain('access.token.value');
    expect(await readSession(env, c.value)).toMatchObject({ sub: 'u1' });
    // access token-ий хугацаа cookie-ий 12 цагийн хугацаагаар дарагдахгүй (refresh үүнээс хамаарна)
    const soon = session({ atExp: Math.floor(Date.now() / 1000) + 10 });
    const back = await readSession(env, (await sessionCookie(env, soon)).value);
    expect(back?.atExp).toBe(soon.atExp);
    expect(back && needsRefresh(back)).toBe(true);
    // session-ийг нэвтрэлтийн түр cookie болгон ашиглах боломжгүй
    expect(await readAuthTx(env, c.value)).toBeNull();
  });

  it('хэт том token → ойлгомжтой алдаа (хөтөч чимээгүй хаяхаас өмнө)', async () => {
    await expect(sessionCookie(env, session({ at: 'x'.repeat(4000) }))).rejects.toThrow(/хэт том/);
  });
});

describe('safeReturnTo', () => {
  it.each([
    ['/map', '/map'],
    ['/map?unit=1', '/map?unit=1'],
    [null, '/today'],
    ['https://evil.com/x', '/today'],
    ['//evil.com', '/today'],
    ['/\\evil.com', '/today'],
    ['map', '/today'],
    ['/.//evil.com', '/today'],
    ['/a/..//evil.com', '/today'],
    ['/%2e//evil.com', '/today'],
  ])('%s → %s', (input, out) => {
    expect(safeReturnTo(input)).toBe(out);
  });
});

it('вэбийн нэвтрэлт Keycloak-ийнхтай ижил хугацаатай: аль нэг нь түрүүлж дуусвал санаандгүй гаргана', () => {
  const realm = JSON.parse(readFileSync('../infra/local/keycloak/gps-realm.json', 'utf8')) as Record<string, unknown>;
  expect(STAFF.sessionTtlSec).toBe(14 * 86_400);
  expect([realm.ssoSessionIdleTimeout, realm.ssoSessionMaxLifespan]).toEqual([
    STAFF.sessionTtlSec,
    STAFF.sessionTtlSec,
  ]);
});
