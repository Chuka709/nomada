// Жолооч аппаасаа машинаа сонгох (M04 [P1]): зөвшөөрөл, нэвтрэхэд автоматаар, өөр жолоочтой машин, маршрутын үед, тусгаарлалт.
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import type { AppUnits } from '../../src/driver-app/app-units.controller';
import type { MyProfile } from '../../src/driver-app/my.controller';
import type { MyUnit } from '../../src/driver-app/my-unit.controller';
import type { AssignmentView } from '../../src/drivers/driver-assignments.controller';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp, type TestUser } from './helpers/app';
import { type FakeIdp, startFakeIdp } from './helpers/fake-idp';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const seeds = buildSeed();
const t = seeds.find((s) => s.groups.length > 2) as TenantSeed;
const other = seeds.find((s) => s.tenant.id !== t.tenant.id) as TenantSeed;
const user = (login: string, s = t) => {
  const u = s.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user('owner');

let owner: Pool;
let api: TestApp;
let idp: FakeIdp;
let units: string[] = [];
let foreign = '';
let one: { id: string; as: TestUser };
let two: { id: string; as: TestUser };

const driver = async (phone: string): Promise<{ id: string; as: TestUser }> => {
  const before = new Set(idp.users.keys());
  const { id } = (await api.post('/v1/drivers', boss, { name: `Жолооч ${phone}`, phone })).json() as { id: string };
  const { token } = (await api.post(`/v1/drivers/${id}/app-access`, boss)).json() as { token: string };
  expect((await api.post('/v1/driver-activation', undefined, { token, pin: '482917' })).statusCode).toBe(200);
  const sub = [...idp.users.keys()].find((k) => !before.has(k)) ?? '';
  return { id, as: { tenantId: t.tenant.id, idpSubject: sub, driver: true } };
};
const u = (i: number): string => units[i] ?? '';
const allow = async (d: { id: string }, ids: string[], as = boss): Promise<AppUnits> => {
  const r = await api.put(`/v1/drivers/${d.id}/app-units`, as, { unit_ids: ids });
  expect(r.statusCode, r.rawPayload.toString()).toBe(200);
  return r.json() as AppUnits;
};
const list = async (d = one): Promise<MyUnit[]> => ((await api.get('/v1/my/units', d.as)).json() as { data: MyUnit[] }).data;
const take = (d: { as: TestUser }, unit: string, extra: object = {}) => api.post('/v1/my/unit', d.as, { unit_id: unit, ...extra });
const leave = (d: { as: TestUser }) => api.post('/v1/my/unit/leave', d.as, {});
const auto = async (d: { as: TestUser }): Promise<boolean> =>
  ((await api.post('/v1/my/unit/auto', d.as, {})).json() as { assigned: boolean }).assigned;
const profile = async (d = one): Promise<MyProfile> => (await api.get('/v1/my/profile', d.as)).json() as MyProfile;
const history = async (d: { id: string }): Promise<AssignmentView[]> =>
  ((await api.get(`/v1/driver-assignments?driver_id=${d.id}`, boss)).json() as { data: AssignmentView[] }).data;
const route = (unit: string, started: boolean, day = 0) =>
  owner.query(
    `INSERT INTO routes (tenant_id, unit_id, service_date, start_at, started_at)
     VALUES ($1, $2, (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date + $4::int, now(), CASE WHEN $3 THEN now() END)`,
    [t.tenant.id, unit, started, day],
  );

const clean = async () => {
  await owner.query('DELETE FROM routes WHERE tenant_id = $1', [t.tenant.id]);
  await owner.query('DELETE FROM drivers WHERE tenant_id = $1', [t.tenant.id]);
  await owner.query(`DELETE FROM users WHERE kind = 'driver'`);
};
beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await clean();
  idp = await startFakeIdp();
  api = await startApp(idp.env);
  const ids = async (s: TenantSeed) =>
    (await owner.query<{ id: string }>(`SELECT id::text AS id FROM units WHERE tenant_id = $1 AND status = 'active' ORDER BY id`, [s.tenant.id])).rows.map((r) => r.id);
  units = await ids(t);
  foreign = (await ids(other))[0] ?? '';
  one = await driver('88120001');
  two = await driver('88120002');
}, 300_000);
beforeEach(async () => {
  for (const x of ['routes', 'driver_assignments', 'driver_units']) await owner.query(`DELETE FROM ${x} WHERE tenant_id = $1`, [t.tenant.id]);
});
afterAll(async () => {
  await clean();
  await api.close();
  await idp.close();
  await owner.end();
});

describe('аппаас машинаа сонгох', () => {
  it('анхнаасаа хаалттай; зөвшөөрсөн машинаа л авна, бууна, түүхэнд «app»', async () => {
    expect(await list()).toEqual([]);
    expect((await profile()).can_choose_unit).toBe(false);
    expect((await take(one, u(0))).statusCode).toBe(404);
    expect((await leave(one)).statusCode).toBe(404);

    expect((await allow(one, [u(0), u(1)])).data.map((x) => x.id).sort()).toEqual([u(0), u(1)].sort());
    expect((await profile()).can_choose_unit).toBe(true);
    expect((await take(one, u(2))).statusCode).toBe(404);
    expect((await take(one, foreign)).statusCode).toBe(404);
    expect((await take(one, u(1))).statusCode).toBe(204);
    expect((await take(one, u(1))).statusCode).toBe(204);
    expect((await profile()).unit?.id).toBe(u(1));
    // Сүүлд явсан нь эхэнд.
    expect((await list()).map((x) => [x.id, x.current, x.occupied])).toEqual([[u(1), true, false], [u(0), false, false]]);
    expect((await leave(one)).statusCode).toBe(204);
    expect((await leave(one)).statusCode).toBe(204);
    expect((await profile()).unit).toBeNull();
    const h = await history(one);
    expect(h.map((x) => [x.unit.id, x.source, x.ended_at !== null])).toEqual([[u(1), 'app', true]]);
  });

  it('нэвтрэхэд: ганц сул машиныг л автоматаар', async () => {
    expect(await auto(one)).toBe(false);
    await allow(one, [u(0), u(1)]);
    expect(await auto(one)).toBe(false);
    await allow(one, [u(0)]);
    await allow(two, [u(0)]);
    expect(await auto(one)).toBe(true);
    expect(await auto(one)).toBe(false);
    expect(await auto(two)).toBe(false);
    expect((await profile()).unit?.id).toBe(u(0));
  });

  it('өөр жолоочтой машин: баталгаажуулж авна, маршрутад яваа бол авахгүй', async () => {
    await allow(one, [u(0)]);
    await allow(two, [u(0)]);
    expect((await take(one, u(0))).statusCode).toBe(204);
    expect((await list(two))[0]).toMatchObject({ current: false, occupied: true });
    const refused = await take(two, u(0));
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'occupied' });
    expect(refused.rawPayload.toString()).not.toContain('88120001');
    expect((await take(two, u(0), { take_over: true })).statusCode).toBe(204);
    expect((await profile(one)).unit).toBeNull();

    await route(u(0), true);
    const busy = await take(one, u(0), { take_over: true });
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toMatchObject({ code: 'on_route' });
    expect((await profile(two)).unit?.id).toBe(u(0));
  });

  it('замд гарсан маршруттай бол солихгүй, буухгүй; гараагүй, хуучин маршрут саад болохгүй', async () => {
    await allow(one, [u(0), u(1)]);
    await take(one, u(0));
    await route(u(0), false);
    await route(u(0), true, -5);
    expect((await take(one, u(1))).statusCode).toBe(204);
    expect((await take(one, u(0))).statusCode).toBe(204);
    await route(u(0), true);
    expect((await take(one, u(1))).json()).toMatchObject({ code: 'on_route' });
    expect((await leave(one)).statusCode).toBe(409);
  });

  it('диспетчер: эрх, бүлгийн хүрээ, буруу утга, үйлдлийн бүртгэл', async () => {
    const path = `/v1/drivers/${one.id}/app-units`;
    const viewer = user('viewer');
    expect((await api.put(path, viewer, { unit_ids: [] })).statusCode).toBe(403);
    expect((await api.get('/v1/my/units', boss)).statusCode).toBe(403);
    expect((await api.get(path, one.as)).statusCode).toBe(403);
    expect((await api.put(path, boss, { unit_ids: [foreign] })).statusCode).toBe(400);
    expect((await api.put(path, boss, { unit_ids: ['x'] })).statusCode).toBe(400);

    // Бүлгээр хязгаарлагдсан хүн харагдахгүй машиныг хасахгүй.
    await allow(one, [u(0), u(1)]);
    const limited = user('dispatcher');
    const { rows: [was] } = await owner.query<{ id: string; unit_access: string }>(
      'SELECT id::text AS id, unit_access FROM users WHERE tenant_id = $1 AND idp_subject = $2', [t.tenant.id, limited.idpSubject]);
    const { rows: [g] } = await owner.query<{ id: string }>(
      `INSERT INTO unit_groups (tenant_id, name) VALUES ($1, 'int сонголт') RETURNING id::text AS id`, [t.tenant.id]);
    try {
      await owner.query('INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES ($1, $2, $3)', [t.tenant.id, g?.id, u(0)]);
      await owner.query('INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES ($1, $2, $3)', [t.tenant.id, was?.id, g?.id]);
      await owner.query('UPDATE drivers SET group_id = $2 WHERE id = $1', [one.id, g?.id]);
      await owner.query(`UPDATE users SET unit_access = 'groups' WHERE id = $1`, [was?.id]);
      const seen = (await api.get(path, limited)).json() as AppUnits;
      expect([seen.data.map((x) => x.id), seen.hidden]).toEqual([[u(0)], 1]);
      expect((await api.put(path, limited, { unit_ids: [u(1)] })).statusCode).toBe(400);
      expect(await allow(one, [], limited)).toEqual({ data: [], hidden: 1 });
      expect(((await api.get(path, boss)).json() as AppUnits).data.map((x) => x.id)).toEqual([u(1)]);
    } finally {
      await owner.query('UPDATE users SET unit_access = $2 WHERE id = $1', [was?.id, was?.unit_access]);
      await owner.query('DELETE FROM user_unit_groups WHERE group_id = $1', [g?.id]);
      await owner.query('UPDATE drivers SET group_id = NULL WHERE id = $1', [one.id]);
      await owner.query('DELETE FROM unit_groups WHERE id = $1', [g?.id]);
    }

    const { rows: log } = await owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND object_type = 'driver' AND object_id = $2 AND changes ? 'choice_units'`, [t.tenant.id, one.id]);
    expect(log[0]?.n).toBeGreaterThan(0);
  });
});
