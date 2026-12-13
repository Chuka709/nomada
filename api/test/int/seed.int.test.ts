// db:seed — seed.sh-ийн гэрээ (pnpm run db:seed -- --history=7d), давтан ажиллуулахад тогтвортой,
// seed-ийн tenant-ууд хоорондоо тусгаарлагдсан.
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { withTenant } from '../../src/db/with-tenant';
import { buildSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';

const opts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const seed = buildSeed();
const seedTenantIds = seed.map((t) => t.tenant.id);

let owner: Pool;
let app: Pool;

const totals = async (): Promise<Record<string, number>> => {
  const { rows } = await owner.query<{ t: string; n: number }>(
    `SELECT 'units' AS t, count(*)::int AS n FROM units WHERE tenant_id = ANY($1)
     UNION ALL SELECT 'groups', count(*)::int FROM unit_groups WHERE tenant_id = ANY($1)
     UNION ALL SELECT 'members', count(*)::int FROM unit_group_members WHERE tenant_id = ANY($1)
     UNION ALL SELECT 'devices', count(*)::int FROM devices WHERE tenant_id = ANY($1)
     UNION ALL SELECT 'geofences', count(*)::int FROM geofences WHERE tenant_id = ANY($1)
     UNION ALL SELECT 'tenants', count(*)::int FROM tenants WHERE id = ANY($1)`,
    [seedTenantIds],
  );
  return Object.fromEntries(rows.map((r) => [r.t, r.n]));
};

beforeAll(() => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  app = createPool({ connectionString: inject('appUrl'), max: 4, connectTimeoutMs: 10_000, applicationName: 't' });
});

afterAll(async () => {
  await app.end();
  await owner.end();
});

describe('db:seed', () => {
  it('3 tenant-ийг өгөгдсөн тоогоор үүсгэнэ, дахин ажиллуулахад өөрчлөгдөхгүй', async () => {
    const first = await runSeed(owner, opts);
    expect(first.map((s) => s.units)).toEqual([20, 80, 200]);
    first.forEach((s, i) => {
      const t = seed[i];
      expect(s.devices).toBe(t?.devices.length);
      expect(s.groups).toBe(t?.groups.length);
      expect(s.geofences).toBe(3);
    });
    const before = await totals();
    expect(before.tenants).toBe(3);

    expect(await runSeed(owner, opts)).toEqual(first);
    expect(await totals()).toEqual(before);
  });

  it('CLI: pnpm run db:seed -- --history=7d (seed.sh-ийн дуудлага)', async () => {
    const { stdout } = await promisify(execFile)('pnpm', ['run', 'db:seed', '--', '--history=7d'], {
      cwd: resolve(__dirname, '../..'),
      env: { ...process.env, DATABASE_URL: inject('ownerUrl') },
      timeout: 60_000,
    });
    expect(stdout).toContain('Демо Логистик ХХК');
    expect(stdout).toMatch(/ХИЙГДЭЭГҮЙ.*--history=7d/);
  });

  it('seed-ийн tenant бүр апп-аар (PgBouncer, gps_api) зөвхөн өөрийн өгөгдлийг харна', async () => {
    for (const t of seed) {
      const seen = await withTenant(
        app,
        t.tenant.id,
        (tx) =>
          tx.query<{ tenant_id: string; n: number }>(
            `SELECT tenant_id::text, count(*)::int AS n FROM units GROUP BY tenant_id
             UNION ALL SELECT tenant_id::text, count(*)::int FROM devices GROUP BY tenant_id
             UNION ALL SELECT tenant_id::text, count(*)::int FROM geofences GROUP BY tenant_id`,
          ),
        opts,
      );
      expect(new Set(seen.map((r) => r.tenant_id))).toEqual(new Set([t.tenant.id]));
      expect(seen[0]?.n).toBe(t.units.length);
    }
  });
});
