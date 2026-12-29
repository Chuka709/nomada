// /v1/addresses (M01): дараалал, геозоны нэр, эрх, модуль, tenant тусгаарлалт, оролтын хязгаар.
import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { MAX_POINTS } from '../../src/addresses/addresses.controller';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [t, other] = buildSeed().filter((s) => s.groups.length > 2) as [TenantSeed, TenantSeed];
const HERE = { lat: 44.1, lon: 97.1 };
const ABROAD = { lat: 39.9, lon: 116.4 };

let api: TestApp;
let owner: Pool;
const user = (s: TenantSeed, login: string) => {
  const u = s.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const ask = (points: unknown, who = user(t, 'viewer')) => api.post('/v1/addresses', who, { points });

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await owner.query(`INSERT INTO app.geo_areas VALUES (1, 'int аймаг, int сум, 1-р баг', ST_MakeEnvelope(97, 44, 97.2, 44.2, 4326))`);
  await owner.query(
    `INSERT INTO geofences (tenant_id, name, kind, geometry, radius_m) VALUES
       ($1, 'int агуулах', 'circle', ST_SetSRID(ST_MakePoint(97.1, 44.1), 4326), 200),
       ($2, 'int өөр', 'circle', ST_SetSRID(ST_MakePoint(97.1, 44.1), 4326), 50)`,
    [t.tenant.id, other.tenant.id],
  );
  api = await startApp();
}, 300_000);

afterAll(async () => {
  await owner.query(`DELETE FROM geofences WHERE name LIKE 'int %'`);
  await owner.query(`DELETE FROM app.geo_areas WHERE label LIKE 'int %'`);
  await owner.query(`INSERT INTO tenant_modules (tenant_id, module) VALUES ($1, 'alerts') ON CONFLICT DO NOTHING`, [t.tenant.id]);
  await api.close();
  await owner.end();
});

it('оролтын дарааллаар; зөвхөн өөрийн геозон; гадаадад null', async () => {
  const r = await ask([ABROAD, HERE]);
  expect(r.statusCode).toBe(200);
  expect(r.json()).toEqual({
    data: [
      { address: null, geofence: null },
      { address: 'int аймаг, int сум, 1-р баг', geofence: 'int агуулах' },
    ],
  });
});

it('буруу оролт 400', async () => {
  for (const points of [undefined, [], [{ lat: 91, lon: 0 }], [{ lat: 1 }], [{ ...HERE, x: 1 }], Array.from({ length: MAX_POINTS + 1 }, () => HERE)]) {
    expect((await ask(points)).statusCode).toBe(400);
  }
  expect((await ask(Array.from({ length: MAX_POINTS }, () => HERE))).statusCode).toBe(200);
});

it('alerts модуль унтарсан: хаяг гарна, геозоны нэр гарахгүй', async () => {
  await owner.query(`DELETE FROM tenant_modules WHERE tenant_id = $1 AND module = 'alerts'`, [t.tenant.id]);
  const r = await ask([HERE], user(t, 'owner'));
  expect(r.json()).toEqual({ data: [{ address: 'int аймаг, int сум, 1-р баг', geofence: null }] });
});

it('positions.view эрхгүй бол 403', async () => {
  const viewer = user(t, 'viewer');
  const role = await owner.query<{ role_id: string }>('SELECT role_id FROM users WHERE id = $1', [viewer.id]);
  const id = role.rows[0]?.role_id;
  await owner.query(`DELETE FROM role_permissions WHERE tenant_id = $1 AND role_id = $2 AND permission = 'positions.view'`, [t.tenant.id, id]);
  try {
    expect((await ask([HERE], viewer)).statusCode).toBe(403);
  } finally {
    await owner.query(`INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES ($1, $2, 'positions.view')`, [t.tenant.id, id]);
  }
});
