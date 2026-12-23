// Машины архив (M06, ADR-0024): чөлөөлөлт, сэргээлт, 24 цагийн устгал, бүлгийн эрх, хязгаар, төлбөрийн сар.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, onTestFinished } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const PREFIX = 'it-arch-';
const IMEI = '869999000004411';

let api: TestApp;
let owner: Pool;
const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const o = user(small, 'owner');
const cleanup = async (): Promise<void> => {
  const ids = `(SELECT id FROM units WHERE name LIKE '${PREFIX}%')`;
  await owner.query(`DELETE FROM device_commands WHERE unit_id IN ${ids}`);
  await owner.query(`DELETE FROM routes WHERE unit_id IN ${ids}`);
  await owner.query(`DELETE FROM driver_assignments WHERE unit_id IN ${ids}`);
  await owner.query(`DELETE FROM devices WHERE unit_id IN ${ids}`);
  await owner.query(`DELETE FROM units WHERE name LIKE '${PREFIX}%'`);
  await owner.query(`DELETE FROM drivers WHERE name LIKE '${PREFIX}%'`);
  await owner.query('UPDATE tenants SET unit_limit = $2 WHERE id = $1', [small.tenant.id, small.tenant.unitLimit]);
};
const create = async (name: string, extra: object = {}): Promise<string> => {
  const r = await api.post('/v1/units', o, { name: `${PREFIX}${name}`, ...extra });
  expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
  return (r.json() as { id: string }).id;
};
const months = async (id: string): Promise<number> =>
  (await owner.query<{ n: number }>('SELECT count(*)::int AS n FROM billing_unit_months WHERE unit_id = $1', [id])).rows[0]?.n ?? -1;
const age = (id: string) => owner.query(`UPDATE units SET created_at = now() - interval '2 days' WHERE id = $1`, [id]);
const archived = async (u = o, q = ''): Promise<string[]> =>
  ((await api.get(`/v1/archived-units?limit=200${q}`, u)).json() as { data: { id: string }[] }).data.map((x) => x.id);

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

describe('машины архив', () => {
  it('архив: хаанаас ч харагдахгүй, төхөөрөмж, жолооч чөлөөлөгдөнө; сэргээхэд төхөөрөмж буцна, сар нэг удаа', async () => {
    const id = await create('нэг', { plate_number: '4411 УБА' });
    expect((await api.post(`/v1/units/${id}/devices`, o, { device_identifier: IMEI, protocol: 'gt06' })).statusCode).toBe(201);
    const d = ((await api.post('/v1/drivers', o, { name: `${PREFIX}жолооч` })).json() as { id: string });
    expect((await api.post('/v1/driver-assignments', o, { driver_id: d.id, unit_id: id })).statusCode).toBeLessThan(300);
    expect(await months(id)).toBe(1);

    const r = await api.post(`/v1/units/${id}/archive`, o, {});
    expect(r.statusCode, JSON.stringify(r.json())).toBe(200);
    expect(r.json()).toMatchObject({ device_released: true });
    expect((await api.get(`/v1/units/${id}`, o)).statusCode).toBe(404);
    expect((await api.post(`/v1/units/${id}/archive`, o, {})).statusCode).toBe(404);
    expect(await archived(o, `&q=${encodeURIComponent('4411уба')}`)).toEqual([id]);
    const open = await owner.query(
      `SELECT 1 FROM devices WHERE unit_id = $1 AND removed_at IS NULL
       UNION ALL SELECT 1 FROM driver_assignments WHERE unit_id = $1 AND ended_at IS NULL`,
      [id],
    );
    expect(open.rowCount).toBe(0);

    expect((await api.post(`/v1/units/${id}/restore`, o, {})).json()).toEqual({ device_restored: true });
    expect((await api.get(`/v1/units/${id}`, o)).json()).toMatchObject({ active: true });
    expect(await archived()).not.toContain(id);
    expect(await months(id)).toBe(1);
    expect((await api.post(`/v1/units/${id}/restore`, o, {})).statusCode).toBe(404);

    // Архивт байхад төхөөрөмж нь өөр машинд холбогдсон бол булаахгүй.
    await api.post(`/v1/units/${id}/archive`, o, {});
    const other = await create('хоёр');
    expect((await api.post(`/v1/units/${other}/devices`, o, { device_identifier: IMEI, protocol: 'gt06' })).statusCode).toBe(201);
    expect((await api.post(`/v1/units/${id}/restore`, o, {})).json()).toEqual({ device_restored: false });
    const log = ((await api.get(`/v1/audit-log?object_type=unit&object_id=${id}`, o)).json() as { data: { action: string }[] });
    expect(log.data.map((x) => x.action)).toEqual(['restore', 'delete', 'restore', 'delete', 'create']);
  });

  it('дуусаагүй маршруттай бол 409, юу ч өөрчлөгдөхгүй; хүлээгдэж буй команд цуцлагдана', async () => {
    const id = await create('маршрут');
    expect((await api.post(`/v1/units/${id}/devices`, o, { device_identifier: '869999000004412', protocol: 'gt06' })).statusCode).toBe(201);
    await owner.query(
      `INSERT INTO device_commands (tenant_id, unit_id, device_id, device_identifier, protocol, type, command, text, created_by, expires_at)
       SELECT tenant_id, unit_id, id, device_identifier, protocol, 'custom', 'getver', 'getver', $2, now() + interval '1 hour'
         FROM devices WHERE unit_id = $1`,
      [id, o.id],
    );
    const route = await owner.query<{ id: string }>(
      `INSERT INTO routes (tenant_id, unit_id, service_date, start_at, created_by)
       VALUES ($1, $2, current_date + 1, now() + interval '1 day', $3) RETURNING id`,
      [small.tenant.id, id, o.id],
    );
    expect((await api.post(`/v1/units/${id}/archive`, o, {})).statusCode).toBe(409);
    expect((await api.delete(`/v1/units/${id}`, o)).statusCode).toBe(409);
    expect((await api.get(`/v1/units/${id}`, o)).statusCode).toBe(200);
    await owner.query('DELETE FROM routes WHERE id = $1', [route.rows[0]?.id]);
    expect((await api.post(`/v1/units/${id}/archive`, o, {})).statusCode).toBe(200);
    const c = await owner.query<{ status: string }>('SELECT status FROM device_commands WHERE unit_id = $1', [id]);
    expect(c.rows.map((x) => x.status)).toEqual(['cancelled']);
  });

  it('устгах: 24 цагт үнэгүй, external_id чөлөөлөгдөнө; хуучин бол 409, сар хэвээр', async () => {
    const id = await create('буруу', { external_id: `${PREFIX}x` });
    expect((await api.delete(`/v1/units/${id}`, o)).statusCode).toBe(204);
    expect(await months(id)).toBe(0);
    expect(await archived()).not.toContain(id);
    expect((await api.post(`/v1/units/${id}/restore`, o, {})).statusCode).toBe(404);
    const again = await create('зөв', { external_id: `${PREFIX}x` });
    await age(again);
    expect((await api.delete(`/v1/units/${again}`, o)).statusCode).toBe(409);
    await api.post(`/v1/units/${again}/archive`, o, {});
    expect((await api.delete(`/v1/units/${again}`, o)).statusCode).toBe(409);
    expect(await months(again)).toBe(1);
    // Архиваас ч 24 цагт устгаж болно.
    const third = await create('гурав');
    await api.post(`/v1/units/${third}/archive`, o, {});
    expect((await api.delete(`/v1/units/${third}`, o)).statusCode).toBe(204);
    expect(await months(third)).toBe(0);
  });

  it('архив хязгаарт тоологдохгүй; сэргээхэд хязгаар шалгагдана', async () => {
    const id = await create('хязгаар');
    await api.post(`/v1/units/${id}/archive`, o, {});
    await owner.query(
      `UPDATE tenants SET unit_limit = (SELECT count(*) FROM units WHERE tenant_id = $1 AND status <> 'deleted') WHERE id = $1`,
      [small.tenant.id],
    );
    expect((await api.post(`/v1/units/${id}/restore`, o, {})).statusCode).toBe(409);
    expect(await archived()).toContain(id);
    await owner.query('UPDATE tenants SET unit_limit = $2 WHERE id = $1', [small.tenant.id, small.tenant.unitLimit]);
  });

  it('эрх: units.configure; бүлгээр хязгаарлагдсан хүн зөвхөн өөрийн бүлгийнхийг', async () => {
    const v = user(medium, 'viewer');
    expect((await api.get('/v1/archived-units', v)).statusCode).toBe(403);
    // Бүлгээр хязгаарлагдсан ч тохируулах эрхтэй хүн: «харагч»-ид түр эзний үүрэг (төгсгөлд буцаана).
    const setRole = (from: string) =>
      owner.query('UPDATE users SET role_id = (SELECT role_id FROM users WHERE id = $2) WHERE id = $1', [v.id, from]);
    const before = await owner.query<{ role_id: string }>('SELECT role_id FROM users WHERE id = $1', [v.id]);
    await setRole(user(medium, 'owner').id);
    onTestFinished(async () => {
      await owner.query('UPDATE users SET role_id = $2 WHERE id = $1', [v.id, before.rows[0]?.role_id]);
    });
    const m = v;
    const mine = ((await api.get('/v1/groups', m)).json() as { data: { id: string }[] }).data[0]?.id;
    if (!mine) throw new Error('бүлэггүй');
    const mo = user(medium, 'owner');
    const make = async (name: string, groups: string[]): Promise<string> => {
      const r = await api.post('/v1/units', mo, { name: `${PREFIX}${name}`, group_ids: groups });
      expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
      return (r.json() as { id: string }).id;
    };
    const inside = await make('дотор', [mine]);
    const outside = await make('гадна', []);
    for (const id of [inside, outside]) expect((await api.post(`/v1/units/${id}/archive`, mo, {})).statusCode).toBe(200);
    expect(await archived(mo)).toEqual(expect.arrayContaining([inside, outside]));
    const me = ((await api.get('/v1/me', m)).json() as { unit_access: string; permissions: string[] });
    expect([me.unit_access, me.permissions.includes('units.configure')]).toEqual(['groups', true]);
    expect(await archived(m)).toEqual([inside]);
    expect((await api.post(`/v1/units/${outside}/restore`, m, {})).statusCode).toBe(404);
    expect((await api.delete(`/v1/units/${outside}`, m)).statusCode).toBe(404);
    expect((await api.post(`/v1/units/${inside}/restore`, m, {})).statusCode).toBe(200);
  });

  it('хуудаслалт', async () => {
    const ids: string[] = [];
    for (const n of ['a', 'b', 'c']) {
      const id = await create(`page-${n}`);
      ids.push(id);
      await api.post(`/v1/units/${id}/archive`, o, {}); // хязгаарт багтаахын тулд нэг нэгээр
    }
    const q = `/v1/archived-units?q=${PREFIX}page-&limit=2`;
    const one = ((await api.get(q, o)).json() as { data: { id: string }[]; next_cursor: string });
    const two = ((await api.get(`${q}&after=${one.next_cursor}`, o)).json() as { data: { id: string }[]; next_cursor: null });
    expect([...one.data, ...two.data].map((x) => x.id)).toEqual([...ids].reverse());
    expect(two.next_cursor).toBeNull();
    expect((await api.get('/v1/archived-units?after=xx', o)).statusCode).toBe(400);
  });
});
