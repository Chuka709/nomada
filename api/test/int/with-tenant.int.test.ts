// withTenant() + PgBouncer transaction mode + RLS — tenant тусгаарлалт (ADR 0005: CI-д заавал).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { assertSafeLoginRole } from '../../src/db/login-role';
import {
  ForbiddenStatementError,
  InvalidTenantIdError,
  TenantContextViolationError,
  withTenant,
  type TenantTx,
} from '../../src/db/with-tenant';

const opts = { appRole: 'gps_app', statementTimeoutMs: 5_000, lockTimeoutMs: 2_000, idleInTxTimeoutMs: 10_000 };
const A = randomUUID();
const B = randomUUID();
const B_UNIT = randomUUID();

let owner: Pool; // superuser `gps`, 5432 шууд
let app: Pool; // `gps_api` → PgBouncer (pool_size=1)

const countUnits = async (tx: TenantTx): Promise<number> =>
  (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM units'))[0]?.n ?? -1;

interface Conn {
  pid: number;
  tenant: string | null;
  usr: string;
  timeout: string;
}
// app.current_tenant_id()-ийг биш current_setting-ийг уншина: NOINHERIT gps_api-д app schema-ийн эрх алга.
const connState = `SELECT pg_backend_pid() AS pid, nullif(current_setting('app.tenant_id', true), '') AS tenant,
                          current_user AS usr, current_setting('statement_timeout') AS timeout`;

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  app = createPool({ connectionString: inject('appUrl'), max: 10, connectTimeoutMs: 10_000, applicationName: 't' });
  await owner.query(`INSERT INTO tenants (id, name, unit_limit) VALUES ($1, 'Тест A', 10), ($2, 'Тест B', 10)`, [A, B]);
  await owner.query(
    `INSERT INTO units (id, tenant_id, name) VALUES
       (gen_random_uuid(), $1, 'A-1'), (gen_random_uuid(), $1, 'A-2'),
       ($3, $2, 'B-1'), (gen_random_uuid(), $2, 'B-2'), (gen_random_uuid(), $2, 'B-3')`,
    [A, B, B_UNIT],
  );
});

afterAll(async () => {
  await app.end();
  await owner.end();
});

describe('withTenant — холболт тасрах', () => {
  it('асуулгын хооронд сервер тасарвал процесс унахгүй: энэ дуудлага алдаатай, дараагийнх ажиллана', async () => {
    const run = withTenant(
      app,
      A,
      async (tx) => {
        const [c] = await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        await owner.query('SELECT pg_terminate_backend($1)', [c?.pid]);
        // Ямар ч асуулга яваагүй байхад 'error' ирнэ.
        await new Promise((done) => setTimeout(done, 300));
        return countUnits(tx);
      },
      opts,
    );
    await expect(run).rejects.toThrow();
    expect(await withTenant(app, A, countUnits, opts)).toBe(2);
  });
});

describe('withTenant — тусгаарлалт', () => {
  it('tenant бүр зөвхөн өөрийн мөрийг харна (WHERE-гүй асуулгад ч)', async () => {
    expect(await withTenant(app, A, countUnits, opts)).toBe(2);
    expect(await withTenant(app, B, countUnits, opts)).toBe(3);
    const found = await withTenant(app, A, (tx) => tx.query('SELECT 1 FROM units WHERE id = $1', [B_UNIT]), opts);
    expect(found).toHaveLength(0);
  });

  it('withTenant-гүй шууд асуулга эрхгүй (NOINHERIT login → 42501, fail closed)', async () => {
    await expect(app.query('SELECT count(*) FROM units')).rejects.toMatchObject({ code: '42501' });
  });

  it('seed-ийн зам: superuser-ээр холбогдсон ч transaction дотор RLS үйлчилнэ', async () => {
    expect(await withTenant(owner, A, countUnits, opts)).toBe(2);
  });

  it('өөр tenant-ийн нэрээр бичихгүй (WITH CHECK → 42501)', async () => {
    await expect(
      withTenant(app, A, (tx) => tx.query(`INSERT INTO units (tenant_id, name) VALUES ($1, 'x')`, [B]), opts),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('withTenant — PgBouncer transaction mode-д context дамжихгүй', () => {
  it('ижил backend холболт дээр дараагийн transaction-д tenant, role, timeout үлдэхгүй', async () => {
    const inside = await withTenant(app, A, async (tx) => (await tx.query<Conn>(connState))[0], opts);
    const { rows } = await app.query<Conn>(connState);
    const after = rows[0];

    expect(inside).toMatchObject({ tenant: A, usr: 'gps_app', timeout: '5s' });
    expect(after?.pid).toBe(inside?.pid); // pool_size=1 → яг ижил backend
    expect(after).toMatchObject({ tenant: null, usr: 'gps_api', timeout: '0' });
  });

  it('fn алдаа шидвэл ROLLBACK, context үлдэхгүй, холболт дахин ашиглагдана', async () => {
    const boom = new Error('boom');
    await expect(
      withTenant(
        app,
        A,
        async (tx) => {
          await tx.query(`INSERT INTO units (tenant_id, name) VALUES ($1, 'буцаагдах')`, [A]);
          throw boom;
        },
        opts,
      ),
    ).rejects.toBe(boom);
    expect(await withTenant(app, A, countUnits, opts)).toBe(2);
    const { rows } = await app.query<Conn>(connState);
    expect(rows[0]).toMatchObject({ tenant: null, usr: 'gps_api' });
  });

  it('SQL алдааны дараа (aborted transaction) ч холболт цэвэр', async () => {
    await expect(withTenant(app, A, (tx) => tx.query('SELECT 1/0'), opts)).rejects.toMatchObject({ code: '22012' });
    expect(await withTenant(app, B, countUnits, opts)).toBe(3);
  });

  it('зэрэгцээ 60 дуудлага: тус бүр зөвхөн өөрийн tenant-ийг харна', async () => {
    const calls = Array.from({ length: 60 }, (_, i) => {
      const tenant = i % 2 === 0 ? A : B;
      return withTenant(
        app,
        tenant,
        async (tx) => {
          const rows = await tx.query<{ tenant_id: string }>('SELECT DISTINCT tenant_id::text FROM units');
          return { tenant, seen: rows.map((r) => r.tenant_id) };
        },
        opts,
      );
    });
    for (const r of await Promise.all(calls)) expect(r.seen).toEqual([r.tenant]);
  });
});

const attempt = (sql: string, values?: unknown[]) => withTenant(app, A, async (tx) => tx.query(sql, values), opts);

describe('withTenant — fn доторх кодоос context-ийг хамгаалах (security-auditor №1, №2)', () => {
  it.each([
    'RESET ROLE',
    'reset role',
    '  /* c */ -- x\n SET ROLE gps_api',
    'SET search_path TO public',
    'COMMIT',
    'BEGIN',
    'ROLLBACK',
    'DISCARD ALL',
    "PREPARE p AS SELECT 1",
    'LISTEN x',
    "DO $$ BEGIN PERFORM 1; END $$",
  ])('session/transaction-ийн удирдлагыг татгалзана: %s', async (sql) => {
    await expect(attempt(sql)).rejects.toBeInstanceOf(ForbiddenStatementError);
  });

  it.each([
    "SELECT set_config('app.tenant_id', $1, true)",
    'SELECT pg_catalog."set_config"(\'role\', \'gps_api\', false)',
    'SELECT pg_advisory_lock(1)',
  ])('context өөрчлөх функцийг татгалзана: %s', async (sql) => {
    await expect(attempt(sql, sql.includes('$1') ? [B] : undefined)).rejects.toBeInstanceOf(ForbiddenStatementError);
  });

  it.each([
    'SELECT 1; SELECT 2',
    ";SET LOCAL app.tenant_id = 'b0000000-0000-7000-8000-000000000002'",
    "/* /* */ */ SET LOCAL app.tenant_id = 'b0000000-0000-7000-8000-000000000002'",
    ';RESET ROLE',
    // critical-reviewer PR #8 №1: `--` comment-ийг PostgreSQL `\r`-ээр дуусгадаг + E'\x3b' (= ;)
    "-- x\rDO E'BEGIN EXECUTE ''SET LOCAL app.tenant_id = ''''b0000000-0000-7000-8000-000000000002'''''' \\x3b END \\x2f\\x2a\nselect \\x2a\\x2f'",
  ])('олон statement, comment-оор шүүлтүүрийг тойрохгүй (PR #8 review): %s', async (sql) => {
    await expect(attempt(sql)).rejects.toBeInstanceOf(ForbiddenStatementError);
  });

  it('comment, string доторх ; /* нь хууль ёсны асуулгыг хаахгүй', async () => {
    const rows = await withTenant(
      app,
      A,
      (tx) => tx.query<{ s: string }>("SELECT ';' || '/*' AS s /* тайлбар */ -- a; b\n"),
      opts,
    );
    expect(rows[0]?.s).toBe(';/*');
  });

  // Өмнө нь COMMIT-ийн өмнөх шалгалт барьдаг байсан; одоо U& нь шүүлтүүрийн түвшинд хаагдана.
  // COMMIT-ийн өмнөх шалгалтыг «session-д үлдэх объект» тестүүд (SELECT … INTO TEMP — текстээр хаагдаагүй) шалгана.
  it('U&-identifier-ээр set_config-ийг нууж бичсэн оролдлого fn-ий үр дүнг буцаахгүй', async () => {
    await expect(
      withTenant(
        app,
        A,
        async (tx) => {
          await tx.query(`SELECT U&"set\\005fconfig"('app.tenant_id', $1, true)`, [B]);
          return tx.query('SELECT id FROM units');
        },
        opts,
      ),
    ).rejects.toBeInstanceOf(ForbiddenStatementError);
  });

  it('lock_timeout, idle_in_transaction_session_timeout тавигдана', async () => {
    const [row] = await withTenant(
      app,
      A,
      (tx) =>
        tx.query<{ lock: string; idle: string }>(
          `SELECT current_setting('lock_timeout') AS lock,
                  current_setting('idle_in_transaction_session_timeout') AS idle`,
        ),
      opts,
    );
    expect(row).toEqual({ lock: '2s', idle: '10s' });
  });
});

describe('сангийн түвшний хаалт (ADR-0008)', () => {
  it('gps_app set_config дуудаж чадахгүй (fn шүүлтүүрийг тойрсон ч)', async () => {
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE gps_app');
      await expect(c.query(`SELECT set_config('app.tenant_id', $1, true)`, [B])).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('login (gps_api) ба gps_app TEMP хүснэгт үүсгэж чадахгүй', async () => {
    await expect(app.query('CREATE TEMP TABLE cr_login (x int)')).rejects.toMatchObject({ code: '42501' });
    // Parser-ийг давсан функц (жишээ нь extension-ий plpgsql) TEMP үүсгэвэл — сан өөрөө татгалзана.
    await owner.query(`CREATE FUNCTION public.cr_mk_temp2() RETURNS int LANGUAGE plpgsql AS
      $$ BEGIN CREATE TEMP TABLE cr_app (x int); RETURN 1; END $$`);
    try {
      await expect(attempt('SELECT public.cr_mk_temp2()')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await owner.query('DROP FUNCTION public.cr_mk_temp2()');
    }
  });

  it('gps_app DO (plpgsql) ажиллуулж чадахгүй, topology/tiger schema-д хандахгүй (critical-reviewer PR #8)', async () => {
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE gps_app');
      await expect(c.query(`DO $$ BEGIN EXECUTE 'SET LOCAL app.tenant_id = ''x'''; END $$`)).rejects.toMatchObject({
        code: '42501',
      });
      await c.query('ROLLBACK');
      const { rows } = await c.query<{ n: string }>(
        "SELECT nspname AS n FROM pg_namespace WHERE nspname IN ('topology', 'tiger', 'tiger_data')",
      );
      for (const { n } of rows) {
        await c.query('BEGIN');
        await c.query('SET LOCAL ROLE gps_app');
        await expect(c.query(`SELECT count(*) FROM ${n}.pg_class_dummy_does_not_matter`)).rejects.toMatchObject({
          code: '42501',
        });
        await c.query('ROLLBACK');
      }
    } finally {
      c.release();
    }
  });

  it('gps_app session advisory lock, large object функц дуудаж чадахгүй', async () => {
    const c = await owner.connect();
    try {
      for (const sql of ['SELECT pg_try_advisory_lock(1)', 'SELECT lo_create(0)', 'SELECT pg_advisory_lock(1)']) {
        await c.query('BEGIN');
        await c.query('SET LOCAL ROLE gps_app');
        await expect(c.query(sql), sql).rejects.toMatchObject({ code: '42501' });
        await c.query('ROLLBACK');
      }
    } finally {
      c.release();
    }
  });

  const MIGRATION = readFileSync(
    resolve(__dirname, '../../../db/postgres/migrations/20261213000500_session_state_lockdown.sql'),
    'utf8',
  );
  const migrationUp = MIGRATION.slice(MIGRATION.indexOf('-- migrate:up'), MIGRATION.indexOf('-- migrate:down'));

  it.each([
    'GRANT TEMPORARY ON DATABASE gps TO PUBLIC',
    'GRANT EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) TO PUBLIC',
    'GRANT EXECUTE ON FUNCTION pg_catalog.lo_open(oid, integer) TO PUBLIC',
    'GRANT EXECUTE ON FUNCTION pg_catalog.pg_advisory_unlock_all() TO PUBLIC',
    'GRANT USAGE ON LANGUAGE plpgsql TO PUBLIC',
    'ALTER ROLE gps_session LOGIN',
  ])('хаалтгүй санд migration зогсоно: %s', async (breakIt) => {
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      await c.query(migrationUp); // хаалттай үед давна
      await c.query(breakIt);
      await expect(c.query(migrationUp)).rejects.toThrow(/ADR-0008/);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('bootstrap дахин ажиллуулахад аюулгүй (idempotent)', async () => {
    const c = await owner.connect();
    try {
      await c.query('BEGIN');
      await c.query(readFileSync(resolve(__dirname, '../../../db/postgres/bootstrap/session_lockdown.sql'), 'utf8'));
      await c.query(migrationUp);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('PostGIS функц хаалтын дор ажиллана (геозон үүсгэх)', async () => {
    const n = await withTenant(
      app,
      A,
      async (tx) => {
        await tx.query(
          `INSERT INTO geofences (tenant_id, name, kind, geometry, radius_m)
           VALUES ($1, 'Тест тойрог', 'circle', ST_GeomFromGeoJSON($2), 100)`,
          [A, JSON.stringify({ type: 'Point', coordinates: [106.9177, 47.9189] })],
        );
        return (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM geofences WHERE tenant_id = $1', [A]))[0]
          ?.n;
      },
      opts,
    );
    expect(n).toBeGreaterThanOrEqual(1);
  });
});

describe('withTenant — session-д үлдэх объект (critical-reviewer №1, №2)', () => {
  // ADR-0008-аар TEMP эрх хураагдсан. Апп-ын давхар хамгаалалтыг (эхэнд/COMMIT-ийн өмнө шалгах) шалгахын тулд
  // энэ блокийн туршид л түр олгоно.
  beforeAll(async () => {
    await owner.query('GRANT TEMPORARY ON DATABASE gps TO gps_app, gps_api');
  });
  afterAll(async () => {
    await owner.query('REVOKE TEMPORARY ON DATABASE gps FROM gps_app, gps_api');
  });

  const tempCount = async (): Promise<number> =>
    withTenant(
      app,
      B,
      async (tx) =>
        (
          await tx.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM pg_class WHERE relnamespace = pg_my_temp_schema()',
          )
        )[0]?.n ?? -1,
      opts,
    );

  // Зөвшөөрсөн SELECT дотроос дуудагдсан функц (жишээ нь extension-ийн plpgsql) TEMP үүсгэвэл — COMMIT-ийн өмнөх
  // шалгалт барина.
  it('функцээр үүссэн TEMP объект commit хийгдэхгүй, дараагийн tenant-д үлдэхгүй', async () => {
    await owner.query(`CREATE FUNCTION public.cr_mk_temp() RETURNS int LANGUAGE plpgsql AS
      $$ BEGIN CREATE TEMP TABLE units (LIKE public.units); RETURN 1; END $$`);
    try {
      await expect(attempt('SELECT public.cr_mk_temp()')).rejects.toBeInstanceOf(TenantContextViolationError);
      expect(await tempCount()).toBe(0);
    } finally {
      await owner.query('DROP FUNCTION public.cr_mk_temp()');
    }
  });

  it.each([
    'CREATE TEMP TABLE cr_stage AS SELECT name FROM units',
    'CREATE TEMP TABLE units (LIKE public.units)',
    'SELECT name INTO TEMP cr_stage2 FROM units',
    'WITH x AS (SELECT name FROM units) SELECT name INTO TEMPORARY units FROM x',
  ])('TEMP үүсгэх statement-ийг шүүлтүүр татгалзана: %s', async (sql) => {
    await expect(attempt(sql)).rejects.toBeInstanceOf(ForbiddenStatementError);
    expect(await tempCount()).toBe(0);
  });

  it.each(["DECLARE c CURSOR WITH HOLD FOR SELECT name FROM units", 'FETCH ALL FROM c', 'CLOSE ALL', 'MOVE c'])(
    'cursor-ийг татгалзана: %s',
    async (sql) => {
      await expect(attempt(sql)).rejects.toBeInstanceOf(ForbiddenStatementError);
    },
  );

  it.each([
    "SELECT query_to_xml('select ' || 'set_con' || 'fig(1,2,3)', true, false, '')",
    "SELECT ts_stat('select 1')",
    `SELECT U&"query\\005fto\\005fxml"('select 1', true, false, '')`,
    `SELECT U&"set\\005fconfig"('app.tenant_id', 'x', false)`,
  ])('динамик SQL, U&-identifier-ийг татгалзана: %s', async (sql) => {
    await expect(attempt(sql)).rejects.toBeInstanceOf(ForbiddenStatementError);
  });

  it('backend дээр өмнө нь үлдсэн TEMP хүснэгт (shadow) байвал fn ажиллахгүй, цэвэрлэгдэнэ', async () => {
    // withTenant-аас гадуур (lint-ээр хориотой зам) gps_api-ээр үүсгэсэн shadow хүснэгт — pool_size=1 тул ижил backend.
    await app.query('CREATE TEMP TABLE units (id uuid, tenant_id uuid, name text)');
    let ran = false;
    await expect(
      withTenant(app, A, async (tx) => { ran = true; return tx.query('SELECT 1'); }, opts),
    ).rejects.toBeInstanceOf(TenantContextViolationError);
    expect(ran).toBe(false);
    expect(await tempCount()).toBe(0);
    expect(await withTenant(app, A, countUnits, opts)).toBe(2);
  });
});

describe('assertSafeLoginRole — boot-ийн шалгалт (security-auditor №1)', () => {
  it('app role өөрөө BYPASSRLS бол татгалзана (critical-reviewer №3)', async () => {
    await owner.query('CREATE ROLE cr_bypass NOLOGIN BYPASSRLS');
    try {
      await expect(assertSafeLoginRole(app, 'cr_bypass')).rejects.toThrow(/BYPASSRLS/);
    } finally {
      await owner.query('DROP ROLE cr_bypass');
    }
  });

  it('gps_app set_config дуудах эрхтэй бол татгалзана (ADR-0008)', async () => {
    await owner.query('GRANT EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) TO gps_app');
    try {
      await expect(assertSafeLoginRole(app, 'gps_app')).rejects.toThrow(/set_config/);
    } finally {
      await owner.query('REVOKE EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) FROM gps_app');
    }
  });

  it('login TEMP эрхтэй бол татгалзана (ADR-0008)', async () => {
    await owner.query('GRANT TEMPORARY ON DATABASE gps TO gps_api');
    try {
      await expect(assertSafeLoginRole(app, 'gps_app')).rejects.toThrow(/TEMP/);
    } finally {
      await owner.query('REVOKE TEMPORARY ON DATABASE gps FROM gps_api');
    }
  });

  it.each([
    ['GRANT USAGE ON LANGUAGE plpgsql TO gps_app', 'REVOKE USAGE ON LANGUAGE plpgsql FROM gps_app', /plpgsql/],
    ['GRANT SELECT ON units TO gps_session', 'REVOKE SELECT ON units FROM gps_session', /gps_session алга эсвэл/],
    [
      'CREATE SCHEMA cr_ext; GRANT USAGE ON SCHEMA cr_ext TO gps_app',
      'DROP SCHEMA cr_ext',
      /schema-д хандана: cr_ext/,
    ],
  ])('boot татгалзана (critical-reviewer PR #8): %s', async (grant, revoke, re) => {
    await owner.query(grant);
    try {
      await expect(assertSafeLoginRole(app, 'gps_app')).rejects.toThrow(re);
    } finally {
      await owner.query(revoke);
    }
  });

  it('gps_session LOGIN-тэй бол татгалзана (security-auditor PR #8 №3)', async () => {
    await owner.query('ALTER ROLE gps_session LOGIN');
    try {
      await expect(assertSafeLoginRole(app, 'gps_app')).rejects.toThrow(/gps_session алга эсвэл LOGIN/);
    } finally {
      await owner.query('ALTER ROLE gps_session NOLOGIN');
    }
  });

  it('login gps_session руу SET ROLE хийж чадвал татгалзана (security-auditor PR #8 №3)', async () => {
    await owner.query('GRANT gps_session TO gps_api WITH SET TRUE');
    try {
      await expect(assertSafeLoginRole(app, 'gps_app')).rejects.toThrow(/gps_session руу SET ROLE/);
    } finally {
      await owner.query('GRANT gps_session TO gps_api WITH SET FALSE');
    }
  });

  it('login нь app role-оос өөр role-ийн гишүүн бол татгалзана (critical-reviewer №3)', async () => {
    await owner.query('CREATE ROLE cr_extra NOLOGIN; GRANT cr_extra TO gps_api');
    try {
      await expect(assertSafeLoginRole(app, 'gps_app')).rejects.toThrow(/өөр role/);
    } finally {
      await owner.query('REVOKE cr_extra FROM gps_api; DROP ROLE cr_extra');
    }
  });

  it('NOINHERIT, superuser биш, хүснэгтийн эзэн биш gps_api-г зөвшөөрнө', async () => {
    await expect(assertSafeLoginRole(app, 'gps_app')).resolves.toBeUndefined();
  });

  it('superuser / эзэн login-ийг татгалзана', async () => {
    await expect(assertSafeLoginRole(owner, 'gps_app')).rejects.toThrow(/superuser|эзэн/);
  });
});

describe('withTenant — API-ийн хамгаалалт', () => {
  it('буруу tenant_id-г сан руу явуулахгүй', async () => {
    const before = app.totalCount;
    await expect(withTenant(app, "x'; RESET ROLE; --", countUnits, opts)).rejects.toBeInstanceOf(InvalidTenantIdError);
    expect(app.totalCount).toBe(before);
  });

  it('transaction дууссаны дараа tx-ийг ашиглахыг хориглоно', async () => {
    let leaked: TenantTx | undefined;
    await withTenant(app, A, (tx) => { leaked = tx; return Promise.resolve(); }, opts);
    await expect(leaked?.query('SELECT 1')).rejects.toThrow(/дууссан/);
  });
});
