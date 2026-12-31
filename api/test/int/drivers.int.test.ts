// Жолоочийн бүртгэл, зураг, машинд оноолт (M04): эрх, бүлгийн хүрээ, хайлт, давхцал, түүх.
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import type { DriverView } from '../../src/drivers/drivers.controller';
import type { AssignmentView } from '../../src/drivers/driver-assignments.controller';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
const user = (login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user('owner');
const dispatcher = user('dispatcher');
const viewer = user('viewer');
const group = t.members[0]?.groupId ?? '';
const inGroup = new Set(t.members.filter((m) => m.groupId === group).map((m) => m.unitId));
const inside = t.units.find((u) => inGroup.has(u.id))?.id ?? '';
const outside = t.units.filter((u) => !t.members.some((m) => m.unitId === u.id && m.groupId === group)).map((u) => u.id);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const DAY = 86_400_000;
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString();

let api: TestApp;
let owner: Pool;
type Assigned = AssignmentView & { replaced: { driver: { name: string }; unit: { id: string } }[] };
const make = async (body: object, as = boss): Promise<DriverView> => {
  const r = await api.post('/v1/drivers', as, body);
  expect(r.statusCode, r.rawPayload.toString()).toBe(201);
  return r.json() as DriverView;
};
const names = async (query: string, as = boss): Promise<string[]> => {
  const r = await api.get(`/v1/drivers${query}`, as);
  expect(r.statusCode, r.rawPayload.toString()).toBe(200);
  return (r.json() as { data: DriverView[] }).data.map((d) => d.name);
};
const assign = (driver: string, unit: string, extra: object = {}, as = boss) =>
  api.post('/v1/driver-assignments', as, { driver_id: driver, unit_id: unit, ...extra });
const history = async (query: string, as = boss) =>
  (await api.get(`/v1/driver-assignments?${query}`, as)).json() as { data: AssignmentView[]; next_cursor: string | null };

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
}, 300_000);
beforeEach(async () => {
  await owner.query('DELETE FROM drivers WHERE tenant_id = $1', [t.tenant.id]);
  await owner.query('DELETE FROM driver_field_defs WHERE tenant_id = $1', [t.tenant.id]);
  await owner.query(`UPDATE users SET unit_access = 'all' WHERE id = $1`, [dispatcher.id]);
  await owner.query('DELETE FROM user_unit_groups WHERE user_id = $1', [dispatcher.id]);
});
afterAll(async () => {
  await owner.query('DELETE FROM drivers WHERE tenant_id = $1', [t.tenant.id]);
  await owner.query(`UPDATE users SET unit_access = 'all' WHERE id = $1`, [dispatcher.id]);
  await owner.query('DELETE FROM user_unit_groups WHERE user_id = $1', [dispatcher.id]);
  await api.close();
  await owner.end();
});
const limit = async () => {
  await owner.query(`UPDATE users SET unit_access = 'groups' WHERE id = $1`, [dispatcher.id]);
  await owner.query('INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES ($1, $2, $3)', [
    t.tenant.id, dispatcher.id, group,
  ]);
};

describe('бүртгэл', () => {
  it('үүсгэх, засах, хайх, хуудаслах, шүүх', async () => {
    await api.post('/v1/driver-fields', boss, { key: 'blood', label: 'Цусны бүлэг', type: 'text' });
    const bat = await make({
      name: 'Бат-Эрдэнэ', phone: '9911-2233', external_id: 'HR-1', licence_number: 'УБ123', licence_classes: ['C', 'B', 'C'],
      licence_expires_on: new Date(Date.now() + 10 * DAY).toISOString().slice(0, 10), group_id: group,
      custom_fields: { blood: 'II' },
    });
    expect(bat).toMatchObject({
      licence_classes: ['B', 'C'], status: 'active', photo_id: null, assignment: null, custom_fields: { blood: 'II' },
      group: { id: group },
    });
    await make({ name: 'Анар', licence_expires_on: ago(1).slice(0, 10) });
    await make({ name: 'Ганаа', licence_expires_on: '2099-01-01' });
    expect(await names('')).toEqual(['Анар', 'Бат-Эрдэнэ', 'Ганаа']);
    for (const q of ['эрдэнэ', '99112233', '9911-22', 'уб123', 'hr-1']) {
      expect(await names(`?q=${encodeURIComponent(q)}`), q).toEqual(['Бат-Эрдэнэ']);
    }
    expect(await names('?q=%25')).toEqual([]);
    expect(await names('?licence_expires_within=30')).toEqual(['Анар', 'Бат-Эрдэнэ']);
    const p1 = (await api.get('/v1/drivers?limit=2', boss)).json() as { next_cursor: string };
    expect(await names(`?limit=2&after=${p1.next_cursor}`)).toEqual(['Ганаа']);

    const r = await api.patch(`/v1/drivers/${bat.id}`, boss, { phone: null, custom_fields: { blood: null } });
    expect(r.json()).toMatchObject({ phone: null, name: 'Бат-Эрдэнэ', custom_fields: {}, licence_number: 'УБ123' });
    expect((await api.post('/v1/drivers', boss, { name: 'x', external_id: 'HR-1' })).statusCode).toBe(409);
    for (const bad of [{}, { name: ' ' }, { name: 'x', licence_classes: ['b'] }, { name: 'x', licence_expires_on: '2026-02-30' },
      { name: 'x', custom_fields: { nope: 1 } }, { name: 'x', extra: 1 }]) {
      expect((await api.post('/v1/drivers', boss, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await api.get('/v1/drivers?after=zzz', boss)).statusCode).toBe(400);
  });

  it('одоогийн машины дугаараар; харагдахгүй машинаар олдохгүй', async () => {
    const d = await make({ name: 'Бат', group_id: group });
    const unit = t.units.find((u) => u.id === outside[0]);
    const plate = `?q=${encodeURIComponent((unit?.plateNumber ?? '').toLowerCase().replace(/ /g, ''))}`;
    expect(plate.length).toBeGreaterThan(6);
    expect(await names(plate)).toEqual([]);
    const a = (await assign(d.id, unit?.id ?? '')).json() as Assigned;
    expect(await names(plate)).toEqual(['Бат']);
    await limit();
    expect([await names('?q=бат', dispatcher), await names(plate, dispatcher)]).toEqual([['Бат'], []]);
    expect((await api.post(`/v1/driver-assignments/${a.id}/end`, boss)).statusCode).toBeLessThan(300);
    expect(await names(plate)).toEqual([]);
  });

  it('эрхгүй хүн жолоочийн мэдээлэл харахгүй', async () => {
    const d = await make({ name: 'Бат' });
    for (const path of ['/v1/drivers', `/v1/drivers/${d.id}`, `/v1/drivers/${d.id}/photo`, '/v1/driver-assignments']) {
      expect((await api.get(path, viewer)).statusCode, path).toBe(403);
    }
    expect((await api.post('/v1/drivers', viewer, { name: 'x' })).statusCode).toBe(403);
    expect((await assign(d.id, inside, {}, viewer)).statusCode).toBe(403);
  });

  it('зураг: нэмэх, солих, устгах; зураг биш файл', async () => {
    const d = await make({ name: 'Бат' });
    const path = `/v1/drivers/${d.id}/photo`;
    const type = { 'content-type': 'image/jpeg' };
    expect((await api.get(path, boss)).statusCode).toBe(404);
    expect((await api.put(path, boss, Buffer.from('<svg/>'), type)).statusCode).toBe(400);
    expect((await api.put(path, boss, { a: 1 })).statusCode).toBe(415);
    const first = (await api.put(path, boss, JPEG, type)).json() as { photo_id: string };
    const second = (await api.put(path, boss, Buffer.concat([JPEG, JPEG]), type)).json() as { photo_id: string };
    expect(second.photo_id).not.toBe(first.photo_id);
    expect((await api.get(`/v1/drivers/${d.id}`, boss)).json()).toMatchObject({ photo_id: second.photo_id });
    const file = await api.get(path, boss);
    expect(file.rawPayload.length).toBe(JPEG.length * 2);
    expect(file.headers['content-type']).toBe('image/jpeg');
    expect((await api.delete(path, boss)).statusCode).toBe(204);
    expect((await api.delete(path, boss)).statusCode).toBe(404);
  });
});

describe('оноолт', () => {
  it('сүүлийнх хүчинтэй: өмнөх машин, өмнөх жолооч чөлөөлөгдөж түүхэнд үлдэнэ', async () => {
    const [a, b] = [await make({ name: 'Бат' }), await make({ name: 'Дорж' })];
    const [u1, u2] = [inside, outside[0] ?? ''];
    const first = (await assign(a.id, u1)).json() as Assigned;
    expect(first).toMatchObject({ ended_at: null, source: 'manual', replaced: [], unit: { id: u1 }, driver: { name: 'Бат' } });
    expect(((await assign(a.id, u1)).json() as Assigned).id).toBe(first.id);
    await assign(b.id, u2);
    const moved = (await assign(a.id, u2)).json() as Assigned;
    expect(moved.replaced.map((r) => [r.driver.name, r.unit.id])).toEqual([['Бат', u1], ['Дорж', u2]]);
    expect(((await assign(a.id, u2)).json() as Assigned)).toMatchObject({ id: moved.id, replaced: [] });
    expect((await api.get(`/v1/drivers/${b.id}`, boss)).json()).toMatchObject({ assignment: null });
    expect((await api.get(`/v1/drivers/${a.id}`, boss)).json()).toMatchObject({ assignment: { id: moved.id, unit: { id: u2 } } });
    expect(await names('?assigned=false')).toEqual(['Дорж']);
    expect(await names('?assigned=true')).toEqual(['Бат']);
    expect((await history(`unit_id=${u2}`)).data.map((x) => [x.driver.name, x.ended_at === null])).toEqual([
      ['Бат', true], ['Дорж', false],
    ]);
    expect((await history(`unit_id=${u2}&current=true`)).data).toHaveLength(1);
    const p1 = await history(`driver_id=${a.id}&limit=1`);
    const p2 = await history(`driver_id=${a.id}&limit=1&after=${p1.next_cursor ?? ''}`);
    expect([p1.data[0]?.id, p2.data[0]?.id, p2.next_cursor]).toEqual([moved.id, first.id, null]);

    const end = `/v1/driver-assignments/${moved.id}/end`;
    expect((await api.post(end, boss, {})).json()).toMatchObject({ id: moved.id, ended_at: expect.any(String) as string });
    expect((await api.post(end, boss, {})).statusCode).toBe(409);
  });

  it('нөхөж бүртгэх: хугацааны хязгаар, хойшхыг орлоно', async () => {
    const [a, b] = [await make({ name: 'Бат' }), await make({ name: 'Дорж' })];
    await assign(a.id, inside, { started_at: ago(2) });
    const r = (await assign(b.id, inside, { started_at: ago(3) })).json() as Assigned;
    expect(r.replaced).toHaveLength(1);
    expect((await history(`unit_id=${inside}`)).data.map((x) => x.driver.name)).toEqual(['Дорж']);
    expect((await assign(a.id, inside, { started_at: ago(91) })).statusCode).toBe(400);
    expect((await assign(a.id, inside, { started_at: ago(-1) })).statusCode).toBe(400);
  });

  it('зэрэг оноох: нэг машинд үргэлж нэг жолооч', async () => {
    const ds = await Promise.all([1, 2, 3, 4, 5].map((i) => make({ name: `Ж${String(i)}` })));
    const rs = await Promise.all(ds.map((d) => assign(d.id, inside)));
    expect(rs.map((r) => r.statusCode)).toEqual([201, 201, 201, 201, 201]);
    expect((await history(`unit_id=${inside}&current=true`)).data).toHaveLength(1);
  });

  it('ажлаас гарсан: оноолт дуусна, дахин оноохгүй; устгахад түүх хамт арилна', async () => {
    const d = await make({ name: 'Бат' });
    await assign(d.id, inside);
    const r = await api.patch(`/v1/drivers/${d.id}`, boss, { status: 'archived' });
    expect(r.json()).toMatchObject({ status: 'archived', assignment: null });
    expect(await names('')).toEqual([]);
    expect(await names('?status=archived')).toEqual(['Бат']);
    expect((await history(`driver_id=${d.id}`)).data).toHaveLength(1);
    expect((await assign(d.id, inside)).statusCode).toBe(409);
    expect((await api.delete(`/v1/drivers/${d.id}`, boss)).statusCode).toBe(204);
    expect((await history(`unit_id=${inside}`)).data).toEqual([]);
  });

  it('бүлгээр хязгаарлагдсан хүн: өөрийн бүлгийн ба харагдах машины жолооч л', async () => {
    const other = outside[0] ?? '';
    const mine = await make({ name: 'Манай', group_id: group });
    const driving = await make({ name: 'Манай машинд' });
    const hidden = await make({ name: 'Өөр' });
    await assign(driving.id, inside);
    await assign(mine.id, other);
    await limit();
    expect(await names('', dispatcher)).toEqual(['Манай', 'Манай машинд']);
    // Харагдахгүй машиныг нэрлэхгүй, тэндээс нь авахгүй.
    expect((await api.get(`/v1/drivers/${mine.id}`, dispatcher)).json()).toMatchObject({ assignment: { unit: null } });
    expect((await assign(mine.id, inside, {}, dispatcher)).statusCode).toBe(409);
    expect((await api.patch(`/v1/drivers/${mine.id}`, dispatcher, { status: 'archived' })).statusCode).toBe(409);
    expect((await api.delete(`/v1/drivers/${mine.id}`, dispatcher)).statusCode).toBe(409);
    expect((await assign(hidden.id, inside, {}, dispatcher)).statusCode).toBe(404);
    expect((await assign(driving.id, other, {}, dispatcher)).statusCode).toBe(404);
    expect((await api.patch(`/v1/drivers/${hidden.id}`, dispatcher, { name: 'x' })).statusCode).toBe(404);
    expect((await api.post('/v1/drivers', dispatcher, { name: 'x' })).statusCode).toBe(400);
    expect((await make({ name: 'Шинэ', group_id: group }, dispatcher)).name).toBe('Шинэ');
    // Архивлахад оноолт дуусаж жолооч харагдахаа больсон ч хариу бүтэн.
    const r = await api.patch(`/v1/drivers/${driving.id}`, dispatcher, { status: 'archived' });
    expect(r.json()).toMatchObject({ name: 'Манай машинд', status: 'archived', assignment: null });
    expect((await api.get(`/v1/drivers/${driving.id}`, dispatcher)).statusCode).toBe(404);
  });
});
