import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseServerEnv } from '@/server/env';
import { internalUrl, oidcConfig } from '@/server/oidc';

const ISSUER = 'https://auth.example/realms/gps';
const base = { OIDC_ISSUER: ISSUER, SESSION_SECRET: 's'.repeat(43) };

afterEach(() => vi.unstubAllGlobals());

describe('Keycloak-ийн дотоод хаяг', () => {
  it('зөвхөн issuer-ийн хаягийг солино', () => {
    const to = 'http://keycloak:8180';
    expect(internalUrl(`${ISSUER}/token?a=1`, ISSUER, to)).toBe('http://keycloak:8180/realms/gps/token?a=1');
    expect(internalUrl('https://auth.example.evil/x', ISSUER, to)).toBe('https://auth.example.evil/x');
  });

  it('сервер дотоод хаягаар асууж, хөтөч рүү нийтийн хаяг өгнө', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(url);
      return Promise.resolve(Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/auth` }));
    });
    const config = await oidcConfig(parseServerEnv({ ...base, OIDC_INTERNAL_ORIGIN: 'http://keycloak:8180/' }));
    expect(asked).toEqual(['http://keycloak:8180/realms/gps/.well-known/openid-configuration']);
    expect(config.serverMetadata().authorization_endpoint).toBe(`${ISSUER}/auth`);
  });

  it('зам бичсэн, эсвэл http биш хаягаар асахгүй; хоосон бол нийтийнхээр', () => {
    for (const bad of ['http://keycloak:8180/realms/gps', 'keycloak:8180'])
      expect(() => parseServerEnv({ ...base, OIDC_INTERNAL_ORIGIN: bad })).toThrow(/OIDC_INTERNAL_ORIGIN/);
    expect(parseServerEnv({ ...base, OIDC_INTERNAL_ORIGIN: '' }).OIDC_INTERNAL_ORIGIN).toBeUndefined();
  });
});
