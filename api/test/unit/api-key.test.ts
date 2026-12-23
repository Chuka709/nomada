import { describe, expect, it } from 'vitest';
import { hashApiKey, newApiKey, parseApiKey } from '../../src/auth/api-key';
import { loadEnv } from '../../src/config/env';

const TENANT = '019b76f9-2c80-770c-af2b-08bf1473d029';

describe('API түлхүүр', () => {
  it('байгууллагын id, hash буцаж гарна; түлхүүр бүр өөр', () => {
    const a = newApiKey(TENANT);
    expect(parseApiKey(a.key)).toEqual({ tenantId: TENANT, hash: a.hash });
    expect(a.hash.equals(hashApiKey(a.key))).toBe(true);
    expect(newApiKey(TENANT).key).not.toBe(a.key);
  });
  it.each(['', 'nmd_', 'nmd_abc', `xxx_${'A'.repeat(64)}`, `nmd_${'A'.repeat(65)}`, `nmd_${'A'.repeat(63)}=`, `nmd_${'A'.repeat(64)}\n`])(
    'буруу хэлбэр: %j',
    (raw) => {
      expect(parseApiKey(raw)).toBeNull();
    },
  );
});

describe('TRUSTED_PROXIES', () => {
  const base = { DATABASE_URL: 'postgres://x/y', OIDC_ISSUER: 'http://localhost/r', CENTRIFUGO_TOKEN_HMAC_SECRET: 'x'.repeat(16) };
  it('хоосон бол хэнд ч итгэхгүй; хаяг, CIDR; буруу утга алдаа', () => {
    expect(loadEnv(base).TRUSTED_PROXIES).toEqual([]);
    expect(loadEnv({ ...base, TRUSTED_PROXIES: '10.0.0.1, 10.1.0.0/16' }).TRUSTED_PROXIES).toEqual(['10.0.0.1', '10.1.0.0/16']);
    expect(() => loadEnv({ ...base, TRUSTED_PROXIES: 'true' })).toThrow();
  });
});
