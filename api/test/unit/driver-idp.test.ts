import { afterEach, expect, it, vi } from 'vitest';
import type { Env } from '../../src/config/env';
import { DriverIdp } from '../../src/driver-app/driver-idp';

const PUBLIC = 'https://auth.example.test/realms/nomada-drivers';
const INNER = 'http://localhost:18092/realms/nomada-drivers';
const account = { login: 'd-1', name: 'Жолооч', tenantId: 't', driverId: 'd', enabled: true };

async function created(extra: Partial<Env>): Promise<string[]> {
  const urls: string[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    urls.push(url);
    return Promise.resolve(
      url.endsWith('/token')
        ? Response.json({ access_token: 't', expires_in: 300 })
        : new Response(null, { status: 201, headers: { location: `${url}/u1` } }),
    );
  });
  const env = { DRIVER_IDP_CLIENT_ID: 'c', DRIVER_IDP_CLIENT_SECRET: 'unit_test_secret', DRIVER_IDP_TIMEOUT_MS: 500, ...extra } as Env;
  expect(await new DriverIdp(env).create(account)).toBe('u1');
  return urls;
}
afterEach(() => vi.unstubAllGlobals());

it('дотоод хаяг өгсөн бол token, удирдлага хоёулаа түүгээр явна', async () => {
  expect(await created({ DRIVER_OIDC_ISSUER: PUBLIC, DRIVER_IDP_REALM_URL: INNER })).toEqual([
    `${INNER}/protocol/openid-connect/token`,
    'http://localhost:18092/admin/realms/nomada-drivers/users',
  ]);
});

it('дотоод хаяг өгөөгүй бол issuer-ээр', async () => {
  expect(await created({ DRIVER_OIDC_ISSUER: PUBLIC })).toEqual([
    `${PUBLIC}/protocol/openid-connect/token`,
    'https://auth.example.test/admin/realms/nomada-drivers/users',
  ]);
});

it('жолоочийн апп хаалттай бол дотоод хаяг түүнийг нээхгүй', async () => {
  vi.stubGlobal('fetch', () => Promise.reject(new Error('дуудах ёсгүй')));
  const env = { DRIVER_IDP_CLIENT_ID: 'c', DRIVER_IDP_CLIENT_SECRET: 'unit_test_secret', DRIVER_IDP_TIMEOUT_MS: 500, DRIVER_IDP_REALM_URL: INNER } as Env;
  await expect(new DriverIdp(env).create(account)).rejects.toMatchObject({ status: 503 });
});
