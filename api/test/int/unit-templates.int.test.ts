// Машины нэртэй загвар (M08): хуулбар хадгалах, хэрэглэх, засвар тараах, хуучин хувилбар, эрх, зэрэг засвар.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import type { UnitTemplate, UnitTemplateDetail } from '../../src/units/unit-templates.controller';
import type { CopyView } from '../../src/units/unit-settings';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const PREFIX = 'it-tpl-';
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
  await owner.query(`DELETE FROM unit_templates WHERE tenant_id = $1`, [T]);
  await owner.query(`DELETE FROM units WHERE name LIKE '${PREFIX}%'`);
  await owner.query(`DELETE FROM unit_field_defs WHERE tenant_id = $1 AND key LIKE 'itt_%'`, [T]);
  await owner.query('UPDATE tenants SET unit_limit = $2 WHERE id = $1', [T, small.tenant.unitLimit]);
};
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- хариуны төрлийг дуудагч хэлнэ
const ok = <R>(r: { statusCode: number; json(): unknown }, status = 200): R => {
  expect(r.statusCode, JSON.stringify(r.json())).toBe(status);
  return r.json() as R;
};
const unit = async (name: string, extra: object = {}): Promise<string> =>
  ok<{ id: string }>(await api.post('/v1/units', o, { name: `${PREFIX}${name}`, ...extra }), 201).id;
const get = async (id: string) => ok<Record<string, unknown>>(await api.get(`/v1/units/${id}`, o));
const tpl = async (id: string, u = o) => ok<UnitTemplateDetail>(await api.get(`/v1/unit-templates/${id}`, u));
const apply = (id: string, body: object, u = o) => api.post(`/v1/unit-templates/${id}/apply`, u, body);

let source: string;
let a: string;
let b: string;

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await cleanup();
  await owner.query('UPDATE tenants SET unit_limit = 500 WHERE id = $1', [T]);
  api = await startApp();
  ok(await api.post('/v1/unit-fields', o, { key: 'itt_firm', label: 'Компани', type: 'text', position: 90 }), 201);
  source = await unit('эх', { type: 'truck', make: 'Howo', capacity_kg: 25_000, custom_fields: { itt_firm: 'Алтан зам' } });
  a = await unit('а', { make: 'MAN' });
  b = await unit('б');
}, 300_000);
afterAll(async () => {
  await cleanup();
  await api.close();
  await owner.end();
});

describe('/v1/unit-templates', () => {
  it('хадгалах → хэрэглэх → эхээс дахин авах → хуучин хувилбартайд тараах', async () => {
    const sensor = ok<{ id: string }>(await api.post(`/v1/units/${source}/sensors`, o, { name: 'Хүчдэл', kind: 'voltage', unit: 'В', sources: [{ param: 'power' }] }), 201);
    const from = { unit_id: source, fields: ['type', 'make'], custom_fields: ['itt_firm'], sensor_ids: [sensor.id] };
    const t = ok<UnitTemplateDetail>(await api.post('/v1/unit-templates', o, { name: ' Howo 25тн ', from }), 201);
    expect(t).toMatchObject({
      name: 'Howo 25тн', version: 1, units_total: 1, units_outdated: 0, units: [{ unit_id: source, version: 1 }],
      content: { fields: { type: 'truck', make: 'Howo' }, custom_fields: { itt_firm: 'Алтан зам' }, sensors: [{ id: sensor.id, name: 'Хүчдэл' }], sensor_calibration: false },
    });

    // Эх машин дараа өөрчлөгдсөн ч загвар хэвээр.
    ok(await api.patch(`/v1/units/${source}`, o, { make: 'Sinotruk' }));
    const body = { version: 1, unit_ids: [a, b] };
    const dry = ok<CopyView>(await apply(t.id, { ...body, validate_only: true }));
    expect(dry.changed.find((c) => c.unit_id === a)?.changes).toEqual([
      { field: 'type', from: 'car' }, { field: 'make', from: 'MAN' }, { field: 'custom_fields.itt_firm', from: null }, { field: `sensors.${sensor.id}`, from: null },
    ]);
    expect((await tpl(t.id)).units_total).toBe(1);
    expect((await get(a)).make).toBe('MAN');
    expect(ok(await apply(t.id, body))).toEqual(dry);
    expect(await get(a)).toMatchObject({ type: 'truck', make: 'Howo', custom_fields: { itt_firm: 'Алтан зам' } });
    expect(await tpl(t.id)).toMatchObject({ units_total: 3, units_outdated: 0 });

    // Шинэ хувилбар: бусад нь хуучирна, эх машин шинэ хувилбартай.
    const v2 = ok<UnitTemplateDetail>(await api.patch(`/v1/unit-templates/${t.id}`, o, { version: 1, from }));
    expect(v2).toMatchObject({ version: 2, units_total: 3, units_outdated: 2, content: { fields: { make: 'Sinotruk' } } });
    // Агуулга ижил бол, эсвэл зөвхөн нэр солиход хувилбар нэмэгдэхгүй.
    expect(ok(await api.patch(`/v1/unit-templates/${t.id}`, o, { version: 2, from }))).toMatchObject({ version: 2, units_outdated: 2 });
    expect(ok(await api.patch(`/v1/unit-templates/${t.id}`, o, { version: 2, name: 'Howo' }))).toMatchObject({ name: 'Howo', version: 2 });
    // Хуучин хувилбарыг харсан хүн бичихгүй.
    expect((await apply(t.id, body)).statusCode).toBe(409);
    expect((await api.patch(`/v1/unit-templates/${t.id}`, o, { version: 1, name: 'x' })).statusCode).toBe(409);
    expect((await get(a)).make).toBe('Howo');
    ok(await apply(t.id, { version: 2, unit_ids: [a] }));
    expect((await get(a)).make).toBe('Sinotruk');
    expect(await tpl(t.id)).toMatchObject({ units_total: 3, units_outdated: 1 });

    // Устгахад машины тохиргоо хэвээр.
    expect((await api.delete(`/v1/unit-templates/${t.id}`, o)).statusCode).toBe(204);
    expect((await api.get(`/v1/unit-templates/${t.id}`, o)).statusCode).toBe(404);
    expect((await get(a)).make).toBe('Sinotruk');
    const log = await owner.query(`SELECT action FROM audit_log WHERE tenant_id = $1 AND object_type = 'unit_template' AND object_id = $2 ORDER BY id`, [T, t.id]);
    expect(log.rows.map((r: { action: string }) => r.action)).toEqual(['create', 'update', 'update', 'delete']);
  }, 60_000);

  it('машин хамгийн сүүлд хэрэглэсэн загвартаа; устсан нэмэлт талбарыг алгасна', async () => {
    ok(await api.post('/v1/unit-fields', o, { key: 'itt_tmp', label: 'Түр', type: 'text', position: 91 }), 201);
    ok(await api.patch(`/v1/units/${source}`, o, { custom_fields: { itt_tmp: 'x' } }));
    const make = async (name: string, from: object) => ok<UnitTemplateDetail>(await api.post('/v1/unit-templates', o, { name, from: { unit_id: source, ...from } }), 201);
    const one = await make('Нэг', { fields: ['type'], custom_fields: ['itt_tmp'] });
    const two = await make('Хоёр', { fields: ['capacity_kg'] });
    await owner.query(`DELETE FROM unit_field_defs WHERE tenant_id = $1 AND key = 'itt_tmp'`, [T]);
    ok(await apply(one.id, { version: 1, unit_ids: [b] }));
    expect((await get(b)).custom_fields).not.toHaveProperty('itt_tmp');
    ok(await apply(two.id, { version: 1, unit_ids: [b] }));
    const list = ok<{ data: UnitTemplate[] }>(await api.get('/v1/unit-templates', o)).data;
    expect(list.map((t) => [t.name, t.units_total])).toEqual([['Нэг', 0], ['Хоёр', 2]]);
    // Архивласан машин тоонд орохгүй.
    ok(await api.post(`/v1/units/${b}/archive`, o, {}));
    expect((await tpl(two.id)).units_total).toBe(1);
    ok(await api.post(`/v1/units/${b}/restore`, o, {}));
  });

  it('буруу бие, давхар нэр, байхгүй машин', async () => {
    const from = { unit_id: source, fields: ['type'] };
    const post = async (body: object) => (await api.post('/v1/unit-templates', o, body)).statusCode;
    const id = ok<UnitTemplateDetail>(await api.post('/v1/unit-templates', o, { name: 'Гурав', from }), 201).id;
    expect(await post({ name: 'ГУРАВ', from })).toBe(409);
    for (const bad of [
      { name: ' ', from }, { name: 'x' }, { name: 'x', from: { unit_id: source } }, { name: 'x', from: { ...from, fields: ['vin'] } },
      { name: 'x', from: { ...from, fields: ['model'] } }, { name: 'x', from: { ...from, unit_id: medium.units[0]?.id } },
    ]) expect(await post(bad), JSON.stringify(bad)).toBe(400);
    expect((await api.patch(`/v1/unit-templates/${id}`, o, { version: 1 })).statusCode).toBe(400);
    expect((await apply(id, { version: 1, unit_ids: [a, medium.units[0]?.id] })).statusCode).toBe(400);
    expect((await apply(id, { version: 1, unit_ids: [] })).statusCode).toBe(400);
    expect((await api.get('/v1/unit-templates/x', o)).statusCode).toBe(400);
  });

  it('тохируулах эрхгүй бол 403', async () => {
    const v = user(small, 'viewer');
    const NIL = '00000000-0000-4000-8000-000000000000';
    expect((await api.get('/v1/unit-templates', v)).statusCode).toBe(403);
    expect((await api.post('/v1/unit-templates', v, {})).statusCode).toBe(403);
    expect((await api.get(`/v1/unit-templates/${NIL}`, v)).statusCode).toBe(403);
    expect((await api.patch(`/v1/unit-templates/${NIL}`, v, {})).statusCode).toBe(403);
    expect((await api.delete(`/v1/unit-templates/${NIL}`, v)).statusCode).toBe(403);
    expect((await apply(NIL, {}, v)).statusCode).toBe(403);
  });
});
