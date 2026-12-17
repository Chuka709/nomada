// POST /v1/units (M06): машин бүртгэх — эрх, анхдагч утга, бүлэг (tenant тусгаарлалт), нэмэлт талбар,
// external_id давхардал ба байгууллагын машины хязгаар (unit_limit) → 409.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const PREFIX = 'it-create-';

let api: TestApp;
let owner: Pool;

const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};

const cleanup = async (): Promise<void> => {
  await owner.query('DELETE FROM units WHERE tenant_id = ANY($1::uuid[]) AND name LIKE $2', [
    [small.tenant.id, medium.tenant.id],
    `${PREFIX}%`,
  ]);
  await owner.query('DELETE FROM unit_field_defs WHERE tenant_id = $1', [small.tenant.id]);
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await cleanup();
  api = await startApp();
}, 300_000);

afterAll(async () => {
  await cleanup();
  await api.close();
  await owner.end();
});

describe('POST /v1/units', () => {
  it('анхдагч утгатай үүсгэнэ; бүлэг, үзүүлэлт, нэмэлт талбартай; жагсаалтад гарна', async () => {
    const o = user(small, 'owner');
    const bare = await api.post('/v1/units', o, { name: `${PREFIX}энгийн` });
    expect(bare.statusCode).toBe(201);
    expect(bare.json()).toMatchObject({
      name: `${PREFIX}энгийн`,
      type: 'car',
      ignition_sensor: 'connected',
      active: true,
      group_ids: [],
      custom_fields: {},
    });

    await owner.query(
      `INSERT INTO unit_field_defs (tenant_id, key, label, type, options) VALUES ($1, 'company', 'Компани', 'select', '{А ХХК,Б ХХК}')`,
      [small.tenant.id],
    );
    const group = small.groups[0];
    if (!group) throw new Error('seed бүлэггүй');
    const full = await api.post('/v1/units', o, {
      name: `${PREFIX}бүрэн`,
      plate_number: '9999 УБА',
      type: 'truck',
      icon: 'truck',
      color: 'red',
      ignition_sensor: 'none',
      make: 'Howo',
      model: 'A7',
      year: 2019,
      fuel_type: 'diesel',
      capacity_kg: 25000,
      external_id: `${PREFIX}ext-1`,
      group_ids: [group.id],
      custom_fields: { company: 'А ХХК' },
    });
    expect(full.statusCode).toBe(201);
    const created = full.json() as { id: string };
    expect(created).toMatchObject({
      external_id: `${PREFIX}ext-1`,
      type: 'truck',
      color: 'red',
      ignition_sensor: 'none',
      year: 2019,
      capacity_kg: 25000,
      group_ids: [group.id],
      custom_fields: { company: 'А ХХК' },
    });
    const got = await api.get(`/v1/units/${created.id}`, user(small, 'dispatcher'));
    expect(got.statusCode).toBe(200);
  });

  it('эрхгүй → 403; буруу бие, тодорхойлогдоогүй нэмэлт талбар → 400', async () => {
    expect((await api.post('/v1/units', user(small, 'dispatcher'), { name: `${PREFIX}x` })).statusCode).toBe(403);
    const o = user(small, 'owner');
    for (const body of [
      {},
      { name: '' },
      { name: `${PREFIX}x`, type: 'rocket' },
      { name: `${PREFIX}x`, year: 1800 },
      { name: `${PREFIX}x`, id: '00000000-0000-4000-8000-000000000000' },
      { name: `${PREFIX}x`, group_ids: ['nope'] },
      { name: `${PREFIX}x`, custom_fields: { not_defined: 'a' } },
      { name: `${PREFIX}x`, custom_fields: { company: 'В ХХК' } },
    ]) {
      expect((await api.post('/v1/units', o, body)).statusCode, JSON.stringify(body)).toBe(400);
    }
  });

  it('нэргүй → 400 ойлгомжтой мессежтэй', async () => {
    const res = await api.post('/v1/units', user(small, 'owner'), { plate_number: '1111 УБА' });
    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(res.json())).toContain('name: заавал');
  });

  it('өөр tenant-ийн бүлэг → 400 (машин үүсэхгүй)', async () => {
    const foreign = medium.groups[0];
    if (!foreign) throw new Error('seed бүлэггүй');
    const res = await api.post('/v1/units', user(small, 'owner'), { name: `${PREFIX}хулгай`, group_ids: [foreign.id] });
    expect(res.statusCode).toBe(400);
    const left = await owner.query('SELECT 1 FROM units WHERE name = $1', [`${PREFIX}хулгай`]);
    expect(left.rowCount).toBe(0);
  });

  it('external_id давхардсан → 409; машины хязгаар хүрсэн → 409', async () => {
    const o = user(small, 'owner');
    const dup = await api.post('/v1/units', o, { name: `${PREFIX}давхар`, external_id: `${PREFIX}ext-1` });
    expect(dup.statusCode).toBe(409);

    const { rows } = await owner.query<{ unit_limit: number; used: number }>(
      `SELECT t.unit_limit, (SELECT count(*)::int FROM units u WHERE u.tenant_id = t.id AND u.status <> 'deleted') AS used
         FROM tenants t WHERE t.id = $1`,
      [small.tenant.id],
    );
    const before = rows[0];
    if (!before) throw new Error('tenant алга');
    await owner.query('UPDATE tenants SET unit_limit = $2 WHERE id = $1', [small.tenant.id, before.used]);
    try {
      const over = await api.post('/v1/units', o, { name: `${PREFIX}хэтэрсэн` });
      expect(over.statusCode).toBe(409);
      expect(JSON.stringify(over.json())).toContain('хязгаар');
    } finally {
      await owner.query('UPDATE tenants SET unit_limit = $2 WHERE id = $1', [small.tenant.id, before.unit_limit]);
    }
  });
});
