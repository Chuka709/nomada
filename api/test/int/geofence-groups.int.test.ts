// /v1/geofence-groups ба Geofence.groups (M01): CRUD, гишүүнчлэл хоёр талаас, шүүлт, эрх, хязгаар.
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { MAX_GEOFENCE_GROUPS } from '../../src/geofences/geofence-groups.controller';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
const NIL = '00000000-0000-4000-8000-000000000000';

let api: TestApp;
let owner: Pool;
const user = (login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
interface Group {
  id: string;
  name: string;
  geofence_count: number;
}
interface G {
  id: string;
  name: string;
  groups: string[];
}
const circle = (name: string) => ({
  name: `int ${name}`,
  kind: 'circle',
  geometry: { type: 'Point', coordinates: [106.9, 47.9] },
  radius_m: 100,
});
const PATH = '/v1/geofence-groups';
const group = async (name: string, geofence_ids: string[] = []): Promise<Group> => {
  const r = await api.post(PATH, user('owner'), { name, geofence_ids });
  expect(r.statusCode).toBe(201);
  return r.json() as Group;
};
const geofence = async (name: string, groups?: string[]): Promise<G> => {
  const r = await api.post('/v1/geofences', user('owner'), { ...circle(name), ...(groups ? { groups } : {}) });
  expect(r.statusCode).toBe(201);
  return r.json() as G;
};
const inGroup = async (id: string): Promise<string[]> =>
  ((await api.get(`/v1/geofences?group_id=${id}`, user('owner'))).json() as { data: G[] }).data.map((g) => g.name);

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
}, 300_000);
const clean = async (): Promise<void> => {
  await owner.query(`DELETE FROM geofences WHERE name LIKE 'int %'`);
  await owner.query('DELETE FROM geofence_groups WHERE tenant_id = $1', [t.tenant.id]);
};
beforeEach(clean);
afterAll(async () => {
  await clean();
  await api.close();
  await owner.end();
});

describe('/v1/geofence-groups', () => {
  it('үүсгэх → нэр, гишүүн өөрчлөх → устгах; геозон үлдэнэ', async () => {
    const o = user('owner');
    const [a, b] = [await geofence('a'), await geofence('b')];
    const res = await api.post(PATH, o, { name: ' Агуулах ', geofence_ids: [a.id, a.id.toUpperCase()] });
    expect(res.statusCode).toBe(201);
    const g = res.json() as Group;
    expect(res.headers.location).toBe(`${PATH}/${g.id}`);
    expect(g).toMatchObject({ name: 'Агуулах', geofence_count: 1 });

    const p = await api.patch(`${PATH}/${g.id}`, o, { name: 'АГУУЛАХ', add: [a.id, b.id] });
    expect(p.json()).toMatchObject({ name: 'АГУУЛАХ', geofence_count: 2 });
    expect(await inGroup(g.id)).toEqual(['int a', 'int b']);
    expect((await api.patch(`${PATH}/${g.id}`, o, { remove: [a.id, NIL] })).json()).toMatchObject({ geofence_count: 1 });
    expect(((await api.get(PATH, user('viewer'))).json() as { data: Group[] }).data).toMatchObject([
      { id: g.id, geofence_count: 1 },
    ]);

    expect((await api.delete(`${PATH}/${g.id}`, o)).statusCode).toBe(204);
    expect((await api.delete(`${PATH}/${g.id}`, o)).statusCode).toBe(404);
    expect((await api.get(`/v1/geofences/${b.id}`, o)).json()).toMatchObject({ groups: [] });
  });

  it('геозоны талаас: үүсгэх, солих, хасах, багц; groups өгөөгүй PATCH гишүүнчлэлийг хөндөхгүй', async () => {
    const o = user('owner');
    const [x, y] = [await group('X'), await group('Y')];
    const g = await geofence('a', [y.id, x.id, x.id]);
    expect(g.groups).toEqual([x.id, y.id].sort());
    const path = `/v1/geofences/${g.id}`;
    expect((await api.get(path, o)).json()).toEqual(g);
    expect((await api.patch(path, o, { name: 'int a2' })).json()).toMatchObject({ groups: g.groups });
    expect((await api.patch(path, o, { groups: [y.id] })).json()).toMatchObject({ name: 'int a2', groups: [y.id] });
    expect((await api.patch(path, o, { groups: [] })).json()).toMatchObject({ groups: [] });

    const batch = await api.post('/v1/geofences/batch', o, {
      items: [{ ...circle('b1'), groups: [x.id] }, circle('b2')],
    });
    expect((batch.json() as { data: G[] }).data.map((d) => d.groups)).toEqual([[x.id], []]);
    expect(await inGroup(x.id)).toEqual(['int b1']);
  });

  it('олдохгүй бүлэг, геозон → 422, юу ч бичигдэхгүй; багцад мөрийн дугаартай', async () => {
    const o = user('owner');
    const g = await geofence('a');
    expect((await api.post(PATH, o, { name: 'X', geofence_ids: [g.id, NIL] })).statusCode).toBe(422);
    expect(((await api.get(PATH, o)).json() as { data: Group[] }).data).toEqual([]);
    expect((await api.post('/v1/geofences', o, { ...circle('b'), groups: [NIL] })).statusCode).toBe(422);
    expect((await api.patch(`/v1/geofences/${g.id}`, o, { name: 'int z', groups: [NIL] })).statusCode).toBe(422);
    const batch = await api.post('/v1/geofences/batch', o, { items: [circle('b'), { ...circle('c'), groups: [NIL] }] });
    expect(batch.statusCode).toBe(422);
    expect(batch.json()).toMatchObject({ errors: [{ index: 1, field: 'groups' }] });
    const { rows } = await owner.query(`SELECT name FROM geofences WHERE name LIKE 'int %'`);
    expect(rows).toEqual([{ name: 'int a' }]);
  });

  it('давхардсан нэр 409, буруу хүсэлт 400, эрхгүй 403', async () => {
    const o = user('owner');
    const g = await group('Агуулах');
    const h = await group('Уурхай');
    expect((await api.post(PATH, o, { name: 'агуулах' })).statusCode).toBe(409);
    expect((await api.patch(`${PATH}/${h.id}`, o, { name: 'АГУУЛАХ' })).statusCode).toBe(409);
    for (const bad of [{}, { name: ' ' }, { x: 1 }, { add: ['x'] }, { add: [NIL], remove: [NIL] }]) {
      expect((await api.patch(`${PATH}/${g.id}`, o, bad)).statusCode).toBe(400);
    }
    expect((await api.get('/v1/geofences?group_id=x', o)).statusCode).toBe(400);
    const v = user('viewer');
    expect((await api.post(PATH, v, { name: 'V' })).statusCode).toBe(403);
    expect((await api.patch(`${PATH}/${g.id}`, v, { name: 'V' })).statusCode).toBe(403);
    expect((await api.delete(`${PATH}/${g.id}`, v)).statusCode).toBe(403);
  });

  it('хязгаар: 200 бүлэг', async () => {
    await owner.query(
      `INSERT INTO geofence_groups (tenant_id, name) SELECT $1, 'n' || i FROM generate_series(1, $2::int) i`,
      [t.tenant.id, MAX_GEOFENCE_GROUPS],
    );
    expect((await api.post(PATH, user('owner'), { name: 'нэмэлт' })).statusCode).toBe(409);
  });
});
