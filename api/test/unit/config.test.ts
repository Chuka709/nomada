import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env';
import {
  assertAllowedStatement,
  ForbiddenStatementError,
  InvalidTenantIdError,
  parseTenantId,
} from '../../src/db/with-tenant';

describe('assertAllowedStatement', () => {
  it.each([
    'SELECT * FROM units WHERE tenant_id = $1',
    'UPDATE units SET name = $2 WHERE tenant_id = $1 AND id = $3',
    'WITH x AS (SELECT 1) SELECT * FROM x',
    "INSERT INTO units (tenant_id, name) VALUES ($1, 'reset role')",
    "SELECT current_setting('app.tenant_id', true)",
    'SELECT pg_try_advisory_xact_lock(1)',
  ])('зөвшөөрнө: %s', (sql) => {
    expect(() => {
      assertAllowedStatement(sql);
    }).not.toThrow();
  });
  it.each([
    'RESET ROLE',
    '\n\t(SET ROLE x)',
    '/* a */ /* b */ COMMIT',
    '-- x\nSTART TRANSACTION',
    'END',
    'ABORT',
    'EXECUTE p',
    'DEALLOCATE ALL',
    'CALL f()',
    "SELECT SET_CONFIG('role', 'x', false)",
    'SELECT pg_advisory_unlock_shared(1)',
    'DECLARE c CURSOR FOR SELECT 1',
    'FETCH NEXT FROM c',
    "SELECT * FROM query_to_xml_and_xmlschema('select 1', true, false, '')",
    "SELECT ts_rewrite('a'::tsquery, 'select 1')",
    'SELECT u&"x"()',
  ])('татгалзана: %s', (sql) => {
    expect(() => {
      assertAllowedStatement(sql);
    }).toThrow(ForbiddenStatementError);
  });
});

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
