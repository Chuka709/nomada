// GET /v1/units, /v1/units/{id}: ACL (app.visible_unit_ids), бүлгийн шүүлтүүр, external_id, updated_since,
// fields, keyset cursor, өөр tenant → 404/хоосон.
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

interface Unit {
  id: string;
  name?: string;
  external_id?: string | null;
  active?: boolean;
  group_ids?: string[];
  updated_at?: string;
}
interface Page {
  data: Unit[];
  next_cursor: string | null;
}

async function all(t: TenantSeed, login: string, query = ''): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 100; i++) {
    const after = cursor ? `&after=${cursor}` : '';
    const res = await api.get(`/v1/units?limit=7${query}${after}`, user(t, login));
    expect(res.statusCode).toBe(200);
    const page = res.json() as Page;
    ids.push(...page.data.map((u) => u.id));
    cursor = page.next_cursor;
    if (!cursor) return ids;
  }
  throw new Error('cursor дуусахгүй байна');
}

function unitsUnder(t: TenantSeed, groupIds: readonly string[]): string[] {
  const set = new Set(groupIds);
  for (let grew = true; grew; ) {
    grew = false;
    for (const g of t.groups) {
      if (g.parentId && set.has(g.parentId) && !set.has(g.id)) {
        set.add(g.id);
        grew = true;
      }
    }
  }
  return [...new Set(t.members.filter((m) => set.has(m.groupId)).map((m) => m.unitId))].sort();
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
}, 300_000);

afterAll(async () => {
  await api.close();
  await owner.end();
});

describe('GET /v1/units', () => {
  it('эзэн бүх машиныг cursor-оор яг нэг удаа, давхардалгүй', async () => {
    const ids = await all(small, 'owner');
    expect([...ids].sort()).toEqual(small.units.map((u) => u.id).sort());
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('харагч зөвхөн олгосон бүлэг ба дэд бүлгийнхийг', async () => {
    const viewer = user(medium, 'viewer');
    expect(viewer.unitAccess).toBe('groups');
    expect((await all(medium, 'viewer')).sort()).toEqual(unitsUnder(medium, viewer.groupIds));
  });

  it('group_id шүүлтүүр; өөр tenant-ийн бүлэг → хоосон', async () => {
    const root = medium.groups.find((g) => g.parentId === null);
    if (!root) throw new Error('root бүлэг алга');
    expect((await all(medium, 'owner', `&group_id=${root.id.toUpperCase()}`)).sort()).toEqual(
      unitsUnder(medium, [root.id]),
    );
    const foreign = small.groups[0];
    if (!foreign) throw new Error('бүлэг алга');
    expect(await all(medium, 'owner', `&group_id=${foreign.id}`)).toEqual([]);
  });

  it('external_id, fields, updated_since', async () => {
    const u = small.units[3];
    if (!u) throw new Error('машин алга');
    const one = (await api.get(`/v1/units?external_id=${encodeURIComponent(u.externalId)}`, user(small, 'owner')))
      .json() as Page;
    expect(one.data.map((x) => x.id)).toEqual([u.id]);
    expect(one.data[0]).toMatchObject({ name: u.name, external_id: u.externalId, active: u.status === 'active' });
    expect(Array.isArray(one.data[0]?.group_ids)).toBe(true);

    const slim = (await api.get(`/v1/units?limit=2&fields=name`, user(small, 'owner'))).json() as Page;
    for (const x of slim.data) expect(Object.keys(x).sort()).toEqual(['id', 'name']);

    const future = new Date(Date.now() + 3_600_000).toISOString();
    const none = (await api.get(`/v1/units?updated_since=${encodeURIComponent(future)}`, user(small, 'owner')))
      .json() as Page;
    expect(none).toEqual({ data: [], next_cursor: null });

    // Синк: машин өөрчлөгдвөл updated_since-ээр гарна.
    // Seed дөнгөж бүх машиныг шинэчилсэн — хамгийн сүүлийн updated_at-аас хойших цагийг авна.
    const { rows } = await owner.query<{ m: Date }>(`SELECT max(updated_at) AS m FROM units WHERE tenant_id = $1`, [
      small.tenant.id,
    ]);
    const since = new Date((rows[0]?.m ?? new Date()).getTime() + 1).toISOString();
    await new Promise((r) => setTimeout(r, 20));
    await owner.query(`UPDATE units SET name = name WHERE id = $1`, [u.id]);
    expect(await all(small, 'owner', `&updated_since=${encodeURIComponent(since)}`)).toEqual([u.id]);
  });

  it('буруу параметр → 400; токенгүй → 401', async () => {
    const o = user(small, 'owner');
    expect((await api.get('/v1/units?limit=0', o)).statusCode).toBe(400);
    expect((await api.get('/v1/units?fields=name,secret', o)).statusCode).toBe(400);
    expect((await api.get('/v1/units?after=bm9wZQ', o)).statusCode).toBe(400);
    expect((await api.get('/v1/units?updated_since=yesterday', o)).statusCode).toBe(400);
    expect((await api.get('/v1/units')).statusCode).toBe(401);
  });
});

describe('GET /v1/units/{unit_id}', () => {
  it('өөрийн машин 200; өөр tenant, харах эрхгүй машин → 404; буруу ID → 400', async () => {
    const u = small.units[0];
    if (!u) throw new Error('машин алга');
    const res = await api.get(`/v1/units/${u.id.toUpperCase()}`, user(small, 'owner'));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: u.id, name: u.name, type: u.type });

    expect((await api.get(`/v1/units/${u.id}`, user(medium, 'owner'))).statusCode).toBe(404);

    const viewer = user(medium, 'viewer');
    const visible = new Set(unitsUnder(medium, viewer.groupIds));
    const hidden = medium.units.find((x) => !visible.has(x.id));
    if (!hidden) throw new Error('харагчид харагдахгүй машин алга');
    expect((await api.get(`/v1/units/${hidden.id}`, viewer)).statusCode).toBe(404);

    expect((await api.get('/v1/units/nope', user(small, 'owner'))).statusCode).toBe(400);
  });
});

describe('PATCH /v1/units/{unit_id}', () => {
  it('group_ids: бүлгийг солино; бүлгээр хязгаарлагдсан — харагдахгүй бүлгийн гишүүнчлэл хэвээр, хоосон/эрхгүй → 400', async () => {
    const [root, second, hidden] = medium.groups;
    if (!root || !second || !hidden) throw new Error('seed: бүлэг дутуу');
    const m = medium.members.find((x) => x.groupId === root.id);
    if (!m) throw new Error('seed: root-д машин алга');
    const uid = m.unitId;
    const groupsOf = async (): Promise<string[]> =>
      (
        await owner.query<{ g: string }>(
          'SELECT group_id::text AS g FROM unit_group_members WHERE tenant_id = $1 AND unit_id = $2 ORDER BY 1',
          [medium.tenant.id, uid],
        )
      ).rows.map((r) => r.g);
    const original = await groupsOf();
    const o = user(medium, 'owner');
    const v = user(medium, 'viewer');
    const { rows } = await owner.query<{ role_id: string }>('SELECT role_id::text FROM users WHERE id = $1', [v.id]);
    try {
      const both = [root.id, hidden.id].sort();
      const res = await api.patch(`/v1/units/${uid}`, o, { group_ids: both });
      expect(res.statusCode).toBe(200);
      expect([...(res.json() as { group_ids: string[] }).group_ids].sort()).toEqual(both);
      expect((await api.patch(`/v1/units/${uid}`, o, { group_ids: [] })).statusCode).toBe(200);
      expect(await groupsOf()).toEqual([]);
      expect((await api.patch(`/v1/units/${uid}`, o, { group_ids: [root.id, root.id] })).statusCode).toBe(400);

      // Харагч: түр паркийн менежер (бүлгийн хязгаар хэвээр, root ба дэд бүлэг second харагдана).
      await owner.query(
        `UPDATE users SET role_id = (SELECT id FROM roles WHERE tenant_id = $1 AND builtin = 'fleet_manager') WHERE id = $2`,
        [medium.tenant.id, v.id],
      );
      await api.patch(`/v1/units/${uid}`, o, { group_ids: both });
      expect((await api.patch(`/v1/units/${uid}`, v, { group_ids: [second.id] })).statusCode).toBe(200);
      expect(await groupsOf()).toEqual([hidden.id, second.id].sort());
      expect((await api.patch(`/v1/units/${uid}`, v, { group_ids: [] })).statusCode).toBe(400);
      expect((await api.patch(`/v1/units/${uid}`, v, { group_ids: [hidden.id] })).statusCode).toBe(400);
      expect(await groupsOf()).toEqual([hidden.id, second.id].sort());
    } finally {
      await owner.query('UPDATE users SET role_id = $2 WHERE id = $1', [v.id, rows[0]?.role_id]);
      await owner.query('DELETE FROM unit_group_members WHERE tenant_id = $1 AND unit_id = $2', [medium.tenant.id, uid]);
      await owner.query(
        'INSERT INTO unit_group_members (tenant_id, unit_id, group_id) SELECT $1, $2, unnest($3::uuid[])',
        [medium.tenant.id, uid, original],
      );
    }
  });

  it('icon, өнгө, асаалтын мэдрэгч, дугаар; null — арилгана; GET-д харагдана', async () => {
    const u = small.units[1];
    if (!u) throw new Error('машин алга');
    const o = user(small, 'owner');
    const res = await api.patch(`/v1/units/${u.id}`, o, {
      icon: 'excavator',
      color: 'yellow',
      ignition_sensor: 'none',
      plate_number: '1234УБА',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: u.id,
      name: u.name,
      icon: 'excavator',
      color: 'yellow',
      ignition_sensor: 'none',
      plate_number: '1234УБА',
    });
    const rule = await api.patch(`/v1/units/${u.id}`, o, { stop_min_minutes: 15, stop_speed_kmh: 6 });
    expect(rule.json()).toMatchObject({ stop_min_minutes: 15, stop_speed_kmh: 6, color: 'yellow' });
    expect((await api.patch(`/v1/units/${u.id}`, o, { stop_min_minutes: 5, stop_speed_kmh: 3 })).statusCode).toBe(200);
    const cleared = await api.patch(`/v1/units/${u.id}`, o, { icon: null, color: null, ignition_sensor: 'connected' });
    expect(cleared.json()).toMatchObject({ icon: null, color: null, ignition_sensor: 'connected', plate_number: '1234УБА' });
    const got = (await api.get(`/v1/units/${u.id}?fields=icon,color,ignition_sensor`, o)).json() as Record<string, unknown>;
    expect(got).toEqual({ id: u.id, icon: null, color: null, ignition_sensor: 'connected' });
  });

  it('марк, загвар, он, түлш, даац; null — арилгана; fields-ээр сонгоно', async () => {
    const u = small.units[3];
    if (!u) throw new Error('машин алга');
    const o = user(small, 'owner');
    const specs = { make: 'Toyota', model: 'Land Cruiser 200', year: 2018, fuel_type: 'diesel', capacity_kg: 750 };
    const res = await api.patch(`/v1/units/${u.id}`, o, specs);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: u.id, name: u.name, ...specs });
    const got = (
      await api.get(`/v1/units/${u.id}?fields=make,model,year,fuel_type,capacity_kg`, o)
    ).json() as Record<string, unknown>;
    expect(got).toEqual({ id: u.id, ...specs });

    const cleared = await api.patch(`/v1/units/${u.id}`, o, { year: null, fuel_type: null, capacity_kg: null });
    expect(cleared.json()).toMatchObject({ make: 'Toyota', year: null, fuel_type: null, capacity_kg: null });
    await api.patch(`/v1/units/${u.id}`, o, { make: null, model: null });
  });

  it('units.configure эрхгүй → 403; харагдахгүй/өөр tenant → 404; буруу утга → 400', async () => {
    const u = small.units[2];
    if (!u) throw new Error('машин алга');
    expect((await api.patch(`/v1/units/${u.id}`, user(small, 'dispatcher'), { color: 'red' })).statusCode).toBe(403);
    expect((await api.patch(`/v1/units/${u.id}`, user(medium, 'owner'), { color: 'red' })).statusCode).toBe(404);

    const o = user(small, 'owner');
    for (const body of [
      {},
      { icon: 'unicorn' },
      { color: 'lime' },
      { ignition_sensor: 'maybe' },
      { ignition_sensor: null },
      { stop_min_minutes: 0 },
      { stop_min_minutes: 121 },
      { stop_min_minutes: null },
      { stop_speed_kmh: 11 },
      { stop_speed_kmh: 2.5 },
      { name: '' },
      { name: null },
      { type: 'tank' },
      { status: 'deleted' },
      { plate_number: 'x'.repeat(21) },
      { make: '' },
      { model: 'x'.repeat(65) },
      { year: 1949 },
      { year: 2018.5 },
      { year: '2018' },
      { fuel_type: 'coal' },
      { capacity_kg: -1 },
      { capacity_kg: 200001 },
    ]) {
      expect((await api.patch(`/v1/units/${u.id}`, o, body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    expect((await api.patch('/v1/units/nope', o, { color: 'red' })).statusCode).toBe(400);
  });
});
