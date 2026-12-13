// withTenant() + PgBouncer transaction mode + RLS — tenant тусгаарлалт (ADR 0005: CI-д заавал).
import { randomUUID } from 'node:crypto';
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

describe('withTenant — fn доторх кодоос context-ийг хамгаалах (security-auditor №1, №2)', () => {
  const attempt = (sql: string, values?: unknown[]) =>
    withTenant(app, A, async (tx) => tx.query(sql, values), opts);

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

  it('олон statement-ийг нэг дуудлагаар явуулахгүй (extended protocol)', async () => {
    await expect(attempt('SELECT 1; SELECT 2')).rejects.toMatchObject({ code: '42601' });
  });

  it('шүүлтүүрийг тойрсон өөрчлөлтийг (U&-identifier) COMMIT-ийн өмнө илрүүлж, үр дүнг буцаахгүй', async () => {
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
    ).rejects.toBeInstanceOf(TenantContextViolationError);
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

describe('assertSafeLoginRole — boot-ийн шалгалт (security-auditor №1)', () => {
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
