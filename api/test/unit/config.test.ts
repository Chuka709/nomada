import { beforeAll, describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env';
import {
  assertAllowedStatement,
  ForbiddenStatementError,
  initStatementParser,
  InvalidTenantIdError,
  parseTenantId,
} from '../../src/db/with-tenant';

const CR_BYPASS =
  "-- x\rDO E'BEGIN EXECUTE ''SET LOCAL app.tenant_id = ''''b0000000-0000-7000-8000-000000000002'''''' \\x3b END \\x2f\\x2a\nselect \\x2a\\x2f'";

describe('assertAllowedStatement', () => {
  beforeAll(async () => {
    await initStatementParser();
  });
  it.each([
    'SELECT /* x */ 1',
    "SELECT ';' AS semi, '/*' AS c",
    'SELECT 1 -- a; b',
    "SELECT * FROM units WHERE name LIKE '/*%'",
    'SELECT 1 AS lo_cation',
    'INSERT INTO units (tenant_id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    'WITH d AS (DELETE FROM units WHERE id = $1 RETURNING id) SELECT count(*) FROM d',
    'TABLE units',
    'SELECT * FROM units WHERE tenant_id = $1',
    'UPDATE units SET name = $2 WHERE tenant_id = $1 AND id = $3',
    'WITH x AS (SELECT 1) SELECT * FROM x',
    "INSERT INTO units (tenant_id, name) VALUES ($1, 'reset role')",
    "SELECT current_setting('app.tenant_id', true)",
    'SELECT pg_try_advisory_xact_lock(1)',
    '-- тайлбар\n  (SELECT 1)',
    'VALUES (1)',
    'DELETE FROM units WHERE tenant_id = $1 AND id = $2',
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
    'SELECT U&"set\\005fconfig"(\'a\', \'b\', true)',
    'SELECT pg_catalog . "set_config"(\'a\', \'b\', true)',
    "SELECT * FROM set_config('a', 'b', true)",
    "SELECT database_to_xml(true, true, '')",
    "SELECT cursor_to_xml('c', 1, true, true, '')",
    'SELECT name INTO TEMP t FROM units',
    'SELECT name INTO t FROM units',
    'EXPLAIN ANALYZE SELECT 1',
    'SELECT 1\0; SET ROLE x',
    'SELECT dblink_exec(\'x\')',
    // security-auditor / critical-reviewer PR #8: regex шүүлтүүрийг тойрсон замууд
    CR_BYPASS,
    ";SET LOCAL app.tenant_id = 'x'",
    "/* /* */ */ SET LOCAL app.tenant_id = 'x'",
    ';RESET ROLE',
    ';DO $$ BEGIN END $$',
    'SELECT 1; SELECT 2',
    '-- x\rSET ROLE gps_api',
    'LISTEN ch',
    'PREPARE p AS SELECT 1',
    'MERGE INTO units USING x ON true WHEN MATCHED THEN DELETE',
    '',
    'SELECT pg_try_advisory_lock(1)',
    'SELECT pg_advisory_unlock_all()',
    'SELECT lo_create(0)',
    'SELECT loread(0, 1)',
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

const OIDC = { OIDC_ISSUER: 'http://localhost:8180/realms/gps', CENTRIFUGO_TOKEN_HMAC_SECRET: 'test_secret_16_chars' };

describe('loadEnv', () => {
  it('анхдагч утгууд', () => {
    const env = loadEnv({ ...OIDC, DATABASE_URL: 'postgresql://u:p@127.0.0.1:6432/gps' });
    expect(env).toMatchObject({ DB_APP_ROLE: 'gps_app', DB_STATEMENT_TIMEOUT_MS: 5000, PORT: 3000 });
  });
  it('алдааны мессежид нууц үг гарахгүй', () => {
    expect(() => loadEnv({ ...OIDC, DATABASE_URL: 'mysql://u:secret@h/db' })).toThrow(/DATABASE_URL/);
    expect(() => loadEnv({ ...OIDC, DATABASE_URL: 'mysql://u:secret@h/db' })).not.toThrow(/secret/);
  });
  it('OIDC: https эсвэл зөвхөн localhost-ийн http, төгсгөлийн / хасна', () => {
    const db = { DATABASE_URL: 'postgresql://u:p@h/db' };
    expect(loadEnv({ ...db, ...OIDC, OIDC_ISSUER: 'https://id.example.mn/realms/gps/' }).OIDC_ISSUER).toBe(
      'https://id.example.mn/realms/gps',
    );
    expect(loadEnv({ ...db, ...OIDC })).toMatchObject({ OIDC_AUDIENCE: 'gps-api', OIDC_JWKS_TIMEOUT_MS: 2000 });
    expect(() => loadEnv({ ...db, OIDC_ISSUER: 'http://id.example.mn/realms/gps' })).toThrow(/OIDC_ISSUER/);
    expect(() => loadEnv({ ...db, ...OIDC, OIDC_JWKS_URL: 'http://evil.example/certs' })).toThrow(/OIDC_JWKS_URL/);
    expect(() => loadEnv(db)).toThrow(/OIDC_ISSUER/);
    expect(() => loadEnv({ ...db, ...OIDC, CENTRIFUGO_TOKEN_HMAC_SECRET: 'short' })).toThrow(/CENTRIFUGO_TOKEN_HMAC_SECRET/);
    expect(() => loadEnv({ ...db, ...OIDC, CENTRIFUGO_TOKEN_HMAC_SECRET: 'short' })).not.toThrow(/short/);
  });
  it('role-ын нэрийг шалгана (SQL-д орох тул)', () => {
    expect(() =>
      loadEnv({ ...OIDC, DATABASE_URL: 'postgresql://u:p@h/db', DB_APP_ROLE: 'gps_app; DROP TABLE units' }),
    ).toThrow(/DB_APP_ROLE/);
  });
});
