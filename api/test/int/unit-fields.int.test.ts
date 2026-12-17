// /v1/unit-fields (нэмэлт талбарын тодорхойлолт) ба PATCH /v1/units/{id} custom_fields (M06): эрх, tenant
// тусгаарлалт, утгыг тодорхойлолттой тулгах, устгахад утга арилах.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];

let api: TestApp;
let owner: Pool;

const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await owner.query('DELETE FROM unit_field_defs WHERE tenant_id = ANY($1::uuid[])', [[small.tenant.id, medium.tenant.id]]);
  api = await startApp();
}, 300_000);

afterAll(async () => {
  await owner.query('DELETE FROM unit_field_defs WHERE tenant_id = ANY($1::uuid[])', [[small.tenant.id, medium.tenant.id]]);
  await api.close();
  await owner.end();
});

describe('/v1/unit-fields', () => {
  it('үүсгэх, жагсаах (дарааллаар), засах, давхар → 409; өөр tenant харахгүй', async () => {
    const o = user(small, 'owner');
    const phone = await api.post('/v1/unit-fields', o, {
      key: 'driver_phone',
      label: 'Жолоочийн утас',
      type: 'text',
      position: 2,
    });
    expect(phone.statusCode).toBe(201);
    expect(phone.json()).toEqual({ key: 'driver_phone', label: 'Жолоочийн утас', type: 'text', options: null, position: 2 });
    const company = await api.post('/v1/unit-fields', o, {
      key: 'company',
      label: 'Компани',
      type: 'select',
      options: ['А ХХК', 'Б ХХК'],
      position: 1,
    });
    expect(company.statusCode).toBe(201);
    expect((await api.post('/v1/unit-fields', o, { key: 'company', label: 'x', type: 'text' })).statusCode).toBe(409);

    const list = (await api.get('/v1/unit-fields', user(small, 'viewer'))).json() as { data: { key: string }[] };
    expect(list.data.map((d) => d.key)).toEqual(['company', 'driver_phone']);
    expect((await api.get('/v1/unit-fields', user(medium, 'owner'))).json()).toEqual({ data: [] });

    const upd = await api.patch('/v1/unit-fields/company', o, { options: ['А ХХК', 'Б ХХК', 'В ХХК'], label: 'Гүйцэтгэгч' });
    expect(upd.json()).toMatchObject({ key: 'company', label: 'Гүйцэтгэгч', options: ['А ХХК', 'Б ХХК', 'В ХХК'] });
    expect((await api.patch('/v1/unit-fields/driver_phone', o, { options: ['a'] })).statusCode).toBe(400);
    expect((await api.patch('/v1/unit-fields/driver_phone', o, { type: 'number' })).statusCode).toBe(400);
    expect((await api.patch('/v1/unit-fields/nope', o, { label: 'x' })).statusCode).toBe(404);
    expect((await api.patch('/v1/unit-fields/company', user(medium, 'owner'), { label: 'x' })).statusCode).toBe(404);
  });

  it('дараалал: нэг хүсэлтээр бүгдийг; дутуу/илүү түлхүүр → 409, юу ч өөрчлөгдөхгүй; эрхгүй → 403', async () => {
    const o = user(medium, 'owner');
    for (const key of ['ra', 'rb', 'rc']) {
      expect((await api.post('/v1/unit-fields', o, { key, label: key, type: 'text', position: 0 })).statusCode).toBe(201);
    }
    const res = await api.put('/v1/unit-fields/order', o, { keys: ['rc', 'ra', 'rb'] });
    expect(res.statusCode).toBe(200);
    const data = (res.json() as { data: { key: string; position: number }[] }).data;
    expect(data.map((d) => [d.key, d.position])).toEqual([
      ['rc', 10],
      ['ra', 20],
      ['rb', 30],
    ]);
    expect((await api.put('/v1/unit-fields/order', o, { keys: ['ra', 'rb'] })).statusCode).toBe(409);
    expect((await api.put('/v1/unit-fields/order', o, { keys: ['ra', 'rb', 'rc', 'zz'] })).statusCode).toBe(409);
    expect((await api.put('/v1/unit-fields/order', o, { keys: ['ra', 'ra', 'rb'] })).statusCode).toBe(400);
    const after = (await api.get('/v1/unit-fields', o)).json() as { data: { key: string }[] };
    expect(after.data.map((d) => d.key)).toEqual(['rc', 'ra', 'rb']);
    expect((await api.put('/v1/unit-fields/order', user(medium, 'viewer'), { keys: ['ra', 'rb', 'rc'] })).statusCode).toBe(
      403,
    );
    for (const key of ['ra', 'rb', 'rc']) await api.delete(`/v1/unit-fields/${key}`, o);
  });

  it('units.configure эрхгүй → 403 (унших эрхтэй ч); буруу тодорхойлолт → 400', async () => {
    const d = user(small, 'dispatcher');
    expect((await api.get('/v1/unit-fields', d)).statusCode).toBe(200);
    expect((await api.post('/v1/unit-fields', d, { key: 'k', label: 'K', type: 'text' })).statusCode).toBe(403);
    expect((await api.patch('/v1/unit-fields/company', d, { label: 'x' })).statusCode).toBe(403);
    expect((await api.delete('/v1/unit-fields/company', d)).statusCode).toBe(403);
    const o = user(small, 'owner');
    for (const body of [
      {},
      { key: 'Bad', label: 'x', type: 'text' },
      { key: 'k', label: '', type: 'text' },
      { key: 'k', label: 'x', type: 'color' },
      { key: 'k', label: 'x', type: 'select' },
      { key: 'k', label: 'x', type: 'text', options: ['a'] },
    ]) {
      expect((await api.post('/v1/unit-fields', o, body)).statusCode, JSON.stringify(body)).toBe(400);
    }
  });
});

describe('PATCH /v1/units/{id} custom_fields', () => {
  it('тодорхойлолттой тулгана; бусад түлхүүр хэвээр; null арилгана; тодорхойлолт устгахад утга арилна', async () => {
    const o = user(small, 'owner');
    const u = small.units[4];
    if (!u) throw new Error('машин алга');
    const set = await api.patch(`/v1/units/${u.id}`, o, {
      custom_fields: { driver_phone: ' 99112233 ', company: 'В ХХК' },
    });
    expect(set.statusCode).toBe(200);
    const cf = (set.json() as { custom_fields: Record<string, unknown> }).custom_fields;
    expect(cf).toMatchObject({ driver_phone: '99112233', company: 'В ХХК' });

    const partial = await api.patch(`/v1/units/${u.id}`, o, { custom_fields: { company: null } });
    const cf2 = (partial.json() as { custom_fields: Record<string, unknown> }).custom_fields;
    expect(cf2.driver_phone).toBe('99112233');
    expect(cf2).not.toHaveProperty('company');

    for (const custom_fields of [{ unknown_key: 'x' }, { company: 'Г ХХК' }, { driver_phone: 5 }, { driver_phone: '' }]) {
      const res = await api.patch(`/v1/units/${u.id}`, o, { custom_fields });
      expect(res.statusCode, JSON.stringify(custom_fields)).toBe(400);
    }
    // Өөр tenant-ийн тодорхойлолт хамаарахгүй.
    const m = medium.units[0];
    if (!m) throw new Error('машин алга');
    expect(
      (await api.patch(`/v1/units/${m.id}`, user(medium, 'owner'), { custom_fields: { driver_phone: '1' } })).statusCode,
    ).toBe(400);

    expect((await api.delete('/v1/unit-fields/driver_phone', o)).statusCode).toBe(204);
    expect((await api.delete('/v1/unit-fields/driver_phone', o)).statusCode).toBe(404);
    const got = (await api.get(`/v1/units/${u.id}?fields=custom_fields`, o)).json() as {
      custom_fields: Record<string, unknown>;
    };
    expect(got.custom_fields).not.toHaveProperty('driver_phone');
  });
});
