// Машины тохиргоо хуулах (M08): сонгосон талбар л, бүгд эсвэл юу ч үгүй, бүлгийн эрх, хоосон утга, урьдчилан харах.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import type { CopyView } from '../../src/units/unit-copy.controller';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const PREFIX = 'it-copy-';
const T = small.tenant.id;
let api: TestApp;
let owner: Pool;
const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const o = user(small, 'owner');
const cleanup = async (): Promise<void> => {
  await owner.query(`DELETE FROM units WHERE name LIKE '${PREFIX}%'`);
  await owner.query(`DELETE FROM unit_groups WHERE name LIKE '${PREFIX}%'`);
  await owner.query(`DELETE FROM unit_field_defs WHERE tenant_id = $1 AND key LIKE 'itc_%'`, [T]);
  await owner.query('UPDATE tenants SET unit_limit = $2 WHERE id = $1', [T, small.tenant.unitLimit]);
};
const create = async (name: string, extra: object = {}): Promise<string> => {
  const r = await api.post('/v1/units', o, { name: `${PREFIX}${name}`, ...extra });
  expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
  return (r.json() as { id: string }).id;
};
const get = async (id: string) => (await api.get(`/v1/units/${id}`, o)).json() as Record<string, unknown>;
const copy = (from: string, body: object, u = o) => api.post(`/v1/units/${from}/copy-settings`, u, body);

let source: string;
let a: string;
let b: string;

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await cleanup();
  await owner.query('UPDATE tenants SET unit_limit = 500 WHERE id = $1', [T]);
  api = await startApp();
  for (const [key, type] of [['itc_firm', 'text'], ['itc_n', 'number']] as const) {
    expect((await api.post('/v1/unit-fields', o, { key, label: key, type, position: 90 })).statusCode).toBe(201);
  }
  source = await create('эх', {
    plate_number: '1111 ААА',
    type: 'truck',
    make: 'Howo',
    year: 2020,
    capacity_kg: 25_000,
    ignition_sensor: 'none',
    custom_fields: { itc_firm: 'Алтан зам' },
  });
  a = await create('а', { plate_number: '2222 ААА', make: 'MAN', model: 'TGX', custom_fields: { itc_n: 7 } });
  b = await create('б', { type: 'truck', make: 'Howo', year: 2020, capacity_kg: 25_000 });
}, 300_000);
afterAll(async () => {
  await cleanup();
  await api.close();
  await owner.end();
});

describe('POST /v1/units/:id/copy-settings', () => {
  const fields = ['type', 'make', 'year', 'capacity_kg'];

  it('урьдчилан харахад бичихгүй; дараа нь зөвхөн сонгосон талбар, бусад нь хэвээр', async () => {
    const body = { unit_ids: [a, b], fields, custom_fields: ['itc_firm'] };
    const before = [await get(a), await get(b)];
    const dry = await copy(source, { ...body, validate_only: true });
    expect(dry.statusCode, JSON.stringify(dry.json())).toBe(200);
    const view = dry.json() as CopyView;
    expect(view.unchanged).toBe(0);
    const changesOf = (id: string) => view.changed.find((c) => c.unit_id === id)?.changes;
    expect(changesOf(a)).toEqual([
      { field: 'type', from: 'car' },
      { field: 'make', from: 'MAN' },
      { field: 'year', from: null },
      { field: 'capacity_kg', from: null },
      { field: 'custom_fields.itc_firm', from: null },
    ]);
    expect(changesOf(b)).toEqual([{ field: 'custom_fields.itc_firm', from: null }]);
    expect([await get(a), await get(b)]).toEqual(before);

    expect((await copy(source, body)).json()).toEqual(view);
    expect(await get(a)).toMatchObject({
      name: `${PREFIX}а`,
      plate_number: '2222 ААА',
      type: 'truck',
      make: 'Howo',
      model: 'TGX',
      year: 2020,
      capacity_kg: 25_000,
      ignition_sensor: 'connected',
      custom_fields: { itc_firm: 'Алтан зам', itc_n: 7 },
    });
    // Дахин хуулахад өөрчлөлтгүй: updated_at хөдлөхгүй.
    const at = (await get(a)).updated_at;
    expect((await copy(source, body)).json()).toEqual({ changed: [], unchanged: 2 });
    expect((await get(a)).updated_at).toBe(at);
    const log = await owner.query(`SELECT 1 FROM audit_log WHERE tenant_id = $1 AND object_type = 'unit' AND object_id = $2 AND action = 'update'`, [T, a]);
    expect(log.rowCount).toBe(1);
  });

  it('аялал, зогсолтын босго хуулагдана', async () => {
    const from = await create('босго', { stop_min_minutes: 20, stop_speed_kmh: 6 });
    const r = await copy(from, { unit_ids: [b], fields: ['stop_min_minutes', 'stop_speed_kmh'] });
    expect((r.json() as CopyView).changed[0]?.changes).toEqual([
      { field: 'stop_min_minutes', from: 5 },
      { field: 'stop_speed_kmh', from: 3 },
    ]);
    expect(await get(b)).toMatchObject({ stop_min_minutes: 20, stop_speed_kmh: 6, make: 'Howo' });
  });

  it('мэдрэгч: нэрээр нь тааруулж засна, байхгүйг нэмнэ; савны хүснэгт зөвхөн сонговол', async () => {
    const [from, x, y] = [await create('мэдрэгчтэй'), await create('мэдрэгч-x'), await create('мэдрэгч-y')];
    type S = { id: string; name: string; unit: string; show: boolean; position: number; calibrations: object[]; sources: object[] };
    const add = async (id: string, body: object): Promise<string> => {
      const r = await api.post(`/v1/units/${id}/sensors`, o, body);
      expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
      return (r.json() as S).id;
    };
    const list = async (id: string) => ((await api.get(`/v1/units/${id}/sensors`, o)).json() as { data: S[] }).data;
    const cal = (table: object[] = [], valid_from: string | null = null, valid_max: number | null = null) => ({ valid_from, valid_min: null, valid_max, table });
    const table = [{ x: 0, y: 0 }, { x: 5, y: 400 }];
    const volts = await add(from, { name: 'Хүчдэл', kind: 'voltage', unit: 'В', sources: [{ param: 'power' }], calibrations: [cal([], null, 40)] });
    const tank = await add(from, {
      name: 'Түлш', kind: 'fuel_level', unit: 'л', sources: [{ param: 'adc1' }],
      calibrations: [cal([{ x: 0, y: 0 }, { x: 5, y: 100 }]), cal(table, '2026-01-01T00:00:00.000Z'), cal([], '2099-01-01T00:00:00.000Z')],
    });
    // y-д өөр савтай ижил нэрт мэдрэгч (том, жижиг үсэг ялгахгүй), өөрийн мэдрэгч.
    const own = [cal([{ x: 0, y: 0 }, { x: 9, y: 200 }])];
    await add(y, { name: 'түлш', kind: 'custom', unit: 'литр', sources: [{ param: 'fuel' }], calibrations: own, show: false });
    await add(y, { name: 'Хаалга', kind: 'digital', sources: [{ param: 'door' }] });
    const stamp = (await get(y)).updated_at;

    const body = { unit_ids: [x, y], sensor_ids: [volts, tank] };
    const view = (await copy(from, { ...body, validate_only: true })).json() as CopyView;
    expect(view.changed.map((c) => c.changes)).toEqual([
      [{ field: `sensors.${volts}`, from: null }, { field: `sensors.${tank}`, from: null }],
      [{ field: `sensors.${volts}`, from: null }],
    ]);
    expect(await list(x)).toEqual([]);
    expect((await copy(from, body)).json()).toEqual(view);
    expect(await list(x)).toMatchObject([
      { name: 'Хүчдэл', unit: 'В', show: true, position: 0, calibrations: [cal([], null, 40)] },
      // Хүснэгтгүй бол литр гэж харуулахгүй.
      { name: 'Түлш', unit: '', show: false, position: 1, sources: [{ param: 'adc1', factor: 1 }], calibrations: [cal()] },
    ]);
    expect(await list(y)).toMatchObject([
      { name: 'түлш', kind: 'custom', unit: 'литр', show: false, position: 0, sources: [{ param: 'fuel', factor: 1 }], calibrations: own },
      { name: 'Хаалга' }, { name: 'Хүчдэл', position: 2 },
    ]);
    expect((await get(y)).updated_at).toBe(stamp);
    expect((await copy(from, body)).json()).toEqual({ changed: [], unchanged: 2 });

    // Хүснэгттэй нь: одоо хүчинтэй үе л, огноогүй.
    const full = (await copy(from, { ...body, sensor_calibration: true })).json() as CopyView;
    expect(full.changed.map((c) => c.changes[0]?.from)).toEqual([['unit', 'calibrations', 'show'], ['kind', 'unit', 'sources', 'calibrations', 'show']]);
    for (const id of [x, y]) {
      expect((await list(id)).find((s) => s.name.toLowerCase() === 'түлш')).toMatchObject({ unit: 'л', show: true, sources: [{ param: 'adc1', factor: 1 }], calibrations: [cal(table)] });
    }
    const log = await owner.query(`SELECT action FROM audit_log WHERE tenant_id = $1 AND object_type = 'unit_sensor' AND object_name LIKE '%мэдрэгч-x · Түлш' ORDER BY id`, [T]);
    expect(log.rows.map((r: { action: string }) => r.action)).toEqual(['create', 'update']);

    // Өөр машины мэдрэгч, 30-аас олон болох, хэт том хүсэлт.
    const ids = (n: number, k: string) => Array.from({ length: n }, (_, i) => `019c0000-0000-7000-8000-${k}${String(i).padStart(11, '0')}`);
    expect((await copy(from, { unit_ids: ids(401, 'a'), sensor_ids: ids(5, 'b') })).statusCode).toBe(400);
    const foreign = await copy(from, { unit_ids: [x], sensor_ids: [(await list(y))[1]?.id] });
    expect(foreign.statusCode).toBe(400);
    const z = await create('дүүрэн');
    for (let i = 0; i < 29; i++) await add(z, { name: `м${String(i)}`, kind: 'custom', sources: [{ param: 'a' }] });
    const over = await copy(from, { unit_ids: [x, z], sensor_ids: [volts, tank], fields: ['type'], sensor_calibration: true });
    expect([over.statusCode, JSON.stringify(over.json())]).toEqual([400, expect.stringContaining('дүүрэн')]);
    expect(await list(z)).toHaveLength(29);
  }, 60_000);

  it('эх машинд хоосон талбар, буруу бие → 400, юу ч өөрчлөгдөхгүй', async () => {
    const before = await get(a);
    const bad: object[] = [
      { unit_ids: [a], fields: ['type', 'model'] },
      { unit_ids: [a], custom_fields: ['itc_n'] },
      { unit_ids: [a], custom_fields: ['__proto__'] },
      { unit_ids: [a], fields: ['name'] },
      { unit_ids: [a], fields: ['stop_min_minutes', 'vin'] },
      { unit_ids: [a], fields: [] },
      { unit_ids: [], fields: ['type'] },
      { unit_ids: [a, source], fields: ['type'] },
      { unit_ids: ['x'], fields: ['type'] },
    ];
    for (const x of bad) expect((await copy(source, x)).statusCode, JSON.stringify(x)).toBe(400);
    expect(await get(a)).toEqual(before);
  });

  it('нэг машин нь өөр байгууллагынх эсвэл архивт бол бусдыг нь ч өөрчлөхгүй', async () => {
    const c = await create('в', { type: 'bus' });
    const gone = await create('г');
    expect((await api.post(`/v1/units/${gone}/archive`, o, {})).statusCode).toBe(200);
    const foreign = medium.units[0]?.id ?? '';
    for (const other of [foreign, gone]) {
      expect((await copy(source, { unit_ids: [c, other], fields: ['type'] })).statusCode).toBe(400);
    }
    expect((await get(c)).type).toBe('bus');
    expect((await copy(gone, { unit_ids: [c], fields: ['type'] })).statusCode).toBe(404);
  });

  it('бүлгээр хязгаарлагдсан хүн зөвхөн өөрт харагдах машинуудын хооронд; эрхгүй бол 403', async () => {
    const limited = small.users.find((u) => u.groupIds.length > 0 && u.email.startsWith('manager@')) ?? user(small, 'viewer');
    const perms = await owner.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES ($1, $2, 'units.configure')
       ON CONFLICT DO NOTHING RETURNING 1`,
      [T, limited.roleId],
    );
    try {
      const access = await owner.query<{ unit_access: string }>('SELECT unit_access FROM users WHERE id = $1', [limited.id]);
      expect(access.rows[0]?.unit_access).toBe('groups');
      const mine = await create('д', { group_ids: [limited.groupIds[0]] });
      const own = await create('е', { type: 'truck', group_ids: [limited.groupIds[0]] });
      expect((await copy(source, { unit_ids: [mine], fields: ['type'] }, limited)).statusCode).toBe(404);
      expect((await copy(own, { unit_ids: [mine, a], fields: ['type'] }, limited)).statusCode).toBe(400);
      expect((await copy(own, { unit_ids: [mine], fields: ['type'] }, limited)).statusCode).toBe(200);
      expect((await get(mine)).type).toBe('truck');
    } finally {
      if (perms.rowCount) {
        await owner.query(`DELETE FROM role_permissions WHERE role_id = $1 AND permission = 'units.configure'`, [limited.roleId]);
      }
    }
    if (perms.rowCount) expect((await copy(source, { unit_ids: [a], fields: ['type'] }, limited)).statusCode).toBe(403);
  });
});
