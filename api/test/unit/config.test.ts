import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env';
import { InvalidTenantIdError, parseTenantId } from '../../src/db/with-tenant';

describe('parseTenantId', () => {
  it('UUID-г жижиг үсгээр буцаана', () => {
    expect(parseTenantId('A0000000-0000-7000-8000-000000000001')).toBe('a0000000-0000-7000-8000-000000000001');
  });
  it.each(['', 'abc', "'; RESET ROLE; --", '00000000-0000-0000-0000-00000000000', 42, null, undefined])(
    'татгалзана: %s',
    (v) => {
      expect(() => parseTenantId(v)).toThrow(InvalidTenantIdError);
    },
  );
});

describe('loadEnv', () => {
  it('анхдагч утгууд', () => {
    const env = loadEnv({ DATABASE_URL: 'postgresql://u:p@127.0.0.1:6432/gps' });
    expect(env).toMatchObject({ DB_APP_ROLE: 'gps_app', DB_STATEMENT_TIMEOUT_MS: 5000, PORT: 3000 });
  });
  it('алдааны мессежид нууц үг гарахгүй', () => {
    expect(() => loadEnv({ DATABASE_URL: 'mysql://u:secret@h/db' })).toThrow(/DATABASE_URL/);
    expect(() => loadEnv({ DATABASE_URL: 'mysql://u:secret@h/db' })).not.toThrow(/secret/);
  });
  it('role-ын нэрийг шалгана (SQL-д орох тул)', () => {
    expect(() =>
      loadEnv({ DATABASE_URL: 'postgresql://u:p@h/db', DB_APP_ROLE: 'gps_app; DROP TABLE units' }),
    ).toThrow(/DB_APP_ROLE/);
  });
});
