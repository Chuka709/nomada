// /v1/orders (M07, ADR-0021 1-р PR): CRUD, эрх, цэгийн хуулбар, төлөв, түүх, импорт.
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import type { OrderView } from '../../src/orders/orders.controller';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
let api: TestApp;
let owner: Pool;
const user = (login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const o = user('dispatcher');
const dropoff = { address: 'int БЗД 26-р хороо', location: { lat: 47.91, lon: 106.95 } };
const make = async (body: object = {}): Promise<OrderView> => {
  const r = await api.post('/v1/orders', o, { dropoff, ...body });
  expect(r.statusCode).toBe(201);
  return r.json() as OrderView;
};
const go = (id: string, body: object) => api.post(`/v1/orders/${id}/status`, o, body);
const events = async (id: string) =>
  ((await api.get(`/v1/orders/${id}`, o)).json() as { events: Record<string, unknown>[] }).events;

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
}, 300_000);

afterAll(async () => {
  await owner.query('DELETE FROM order_events WHERE tenant_id = $1', [t.tenant.id]);
  await owner.query('DELETE FROM orders WHERE tenant_id = $1', [t.tenant.id]);
  await owner.query(`DELETE FROM places WHERE name LIKE 'int %'`);
  await api.close();
  await owner.end();
});

describe('/v1/orders', () => {
  it('orders.manage-гүй хүн харахгүй, бичихгүй', async () => {
    const { id } = await make();
    const v = user('viewer');
    expect((await api.get('/v1/orders', v)).statusCode).toBe(403);
    expect((await api.get('/v1/orders/summary', v)).statusCode).toBe(403);
    expect((await api.get(`/v1/orders/${id}`, v)).statusCode).toBe(403);
    expect((await api.post('/v1/orders', v, { dropoff })).statusCode).toBe(403);
    expect((await api.post('/v1/orders/batch', v, { items: [{ dropoff }] })).statusCode).toBe(403);
    expect((await api.patch(`/v1/orders/${id}`, v, { note: 'x' })).statusCode).toBe(403);
    expect((await api.post(`/v1/orders/${id}/status`, v, { status: 'delivered' })).statusCode).toBe(403);
  });

  it('үүсгэх, засах; түүхэнд өмнөх ба дараах утга; өөрчлөлтгүй бол мөр нэмэгдэхгүй', async () => {
    const a = await make({ customer: ' Бат ', weight_kg: 120.5, pickup: { address: 'int Агуулах' } });
    expect(a).toMatchObject({
      status: 'new', attempt: 1, customer: 'Бат', weight_kg: 120.5, phone: null,
      pickup: { address: 'int Агуулах', location: null }, dropoff: { ...dropoff, place_id: null },
    });
    const b = await make();
    expect(b.number).toBe(a.number + 1);
    const path = `/v1/orders/${a.id}`;
    const from = '2026-12-24T09:00:00+08:00';
    const r = await api.patch(path, o, { customer: 'Дорж', pickup: null, dropoff: { ...dropoff, from } });
    expect(r.json()).toMatchObject({ customer: 'Дорж', pickup: null, dropoff: { from: '2026-12-24T01:00:00.000Z' }, weight_kg: 120.5 });
    expect((await api.patch(path, o, { customer: 'Дорж' })).statusCode).toBe(200);
    const h = await events(a.id);
    expect(h.map((e) => e.kind)).toEqual(['edited', 'created']);
    expect(h[0]).toMatchObject({ changes: { customer: ['Бат', 'Дорж'] }, actor: o.displayName });
  });

  it('буруу утга → 400', async () => {
    const bad: object[] = [
      {},
      { dropoff: {} },
      { dropoff: { address: 'x', place_id: randomUUID() } },
      { dropoff: { place_id: randomUUID() } },
      { dropoff: { address: 'x', from: '2026-12-24T10:00:00Z', to: '2026-12-24T09:00:00Z' } },
      { dropoff: { address: 'x', from: '2026-12-24' } },
      { dropoff: { address: 'x', location: { lat: 91, lon: 0 } } },
      { dropoff, weight_kg: 0 },
      { dropoff, status: 'delivered' },
    ];
    for (const b of bad) expect((await api.post('/v1/orders', o, b)).statusCode, JSON.stringify(b)).toBe(400);
  });

  it('бүртгэлтэй цэгийг хуулна: шинэ захиалга цэгээ дагаж, замд гарсан нь хэвээр', async () => {
    const place = (
      await api.post('/v1/places', o, { name: 'int дэлгүүр', location: { lat: 47.9, lon: 106.9 } })
    ).json() as { id: string };
    const fresh = await make({ dropoff: { place_id: place.id } });
    const going = await make({ dropoff: { place_id: place.id.toUpperCase() } });
    expect(fresh.dropoff).toMatchObject({ name: 'int дэлгүүр', address: 'int дэлгүүр', location: { lat: 47.9, lon: 106.9 } });
    expect((await go(going.id, { status: 'in_progress' })).statusCode).toBe(200);
    expect((await api.patch(`/v1/places/${place.id}`, o, { address: 'int шинэ' })).statusCode).toBe(200);
    expect((await api.get(`/v1/orders/${fresh.id}`, o)).json()).toMatchObject({ dropoff: { address: 'int шинэ' } });
    expect((await api.get(`/v1/orders/${going.id}`, o)).json()).toMatchObject({ dropoff: { address: 'int дэлгүүр' } });
    // Цэг нь засагдсан ч замд яваагийн цагийг өөрчилж болно, хуулбар хаяг хэвээр.
    const later = await api.patch(`/v1/orders/${going.id}`, o, {
      dropoff: { place_id: place.id, to: '2026-12-25T00:00:00Z' },
    });
    expect(later.json()).toMatchObject({ dropoff: { address: 'int дэлгүүр', to: '2026-12-25T00:00:00.000Z' } });
    expect((await api.delete(`/v1/places/${place.id}`, o)).statusCode).toBe(204);
    expect((await api.get(`/v1/orders/${fresh.id}`, o)).json()).toMatchObject({ dropoff: { place_id: null, address: 'int шинэ' } });
  });

  it('төлөв: зөв шилжилт, давтан илгээх, шалтгаан, буцаах', async () => {
    const { id } = await make();
    expect((await go(id, { status: 'accepted' })).statusCode).toBe(409);
    expect((await go(id, { status: 'assigned' })).statusCode).toBe(400);
    const at = new Date(Date.now() - 3_600_000).toISOString();
    const action = { status: 'in_progress', action_id: randomUUID(), occurred_at: at };
    expect((await go(id, action)).json()).toMatchObject({ status: 'in_progress', status_at: at });
    expect((await go(id, action)).statusCode).toBe(200);
    expect(await events(id)).toHaveLength(2);
    expect((await go((await make()).id, action)).statusCode).toBe(409);
    expect((await go(id, { status: 'delivered', occurred_at: '2099-01-01T00:00:00Z' })).statusCode).toBe(400);
    expect((await go(id, { status: 'delivered', occurred_at: '2020-01-01T00:00:00Z' })).statusCode).toBe(400);
    expect((await go(id, { status: 'failed' })).statusCode).toBe(400);
    expect((await go(id, { status: 'failed', reason: 'other' })).statusCode).toBe(400);
    expect((await go(id, { status: 'failed', reason: 'absent' })).statusCode).toBe(200);
    expect((await go(id, { status: 'new' })).json()).toMatchObject({ status: 'new', attempt: 2 });
    expect((await go(id, { status: 'delivered' })).statusCode).toBe(200);
    expect((await go(id, { status: 'cancelled' })).statusCode).toBe(409);
    expect((await go(id, { status: 'new' })).statusCode).toBe(400);
    expect((await go(id, { status: 'new', note: 'андуурсан' })).json()).toMatchObject({ status: 'new', attempt: 2 });
    expect((await go(randomUUID(), { status: 'delivered' })).statusCode).toBe(404);
  });

  it('замд гарсны дараа хаяг, ачаа өөрчлөгдөхгүй; утас, цаг болно; дууссан бол юу ч болохгүй', async () => {
    const { id } = await make({ goods: 'Цемент' });
    const path = `/v1/orders/${id}`;
    await go(id, { status: 'in_progress' });
    expect((await api.patch(path, o, { goods: 'Тоосго' })).statusCode).toBe(409);
    expect((await api.patch(path, o, { dropoff: { address: 'int өөр' } })).statusCode).toBe(409);
    const later = { ...dropoff, to: '2026-12-25T00:00:00Z' };
    expect((await api.patch(path, o, { phone: '99112233', dropoff: later })).statusCode).toBe(200);
    const blank = await make({ dropoff: { address: 'int тэмдэггүй' } });
    await go(blank.id, { status: 'in_progress' });
    const pin = (lat: number) => ({ dropoff: { address: 'int тэмдэггүй', location: { lat, lon: 106.9 } } });
    expect((await api.patch(`/v1/orders/${blank.id}`, o, pin(47.9))).statusCode).toBe(200);
    expect((await api.patch(`/v1/orders/${blank.id}`, o, pin(47.8))).statusCode).toBe(409);
    await go(id, { status: 'delivered' });
    expect((await api.patch(path, o, { note: 'x' })).statusCode).toBe(409);
  });

  it('жагсаалт: шүүлтүүр, хайлт (% тэмдэгт), хуудаслалт, тоо', async () => {
    const key = `K${String(Date.now())}`;
    const a = await make({ customer: `${key} 100%`, dropoff: { address: 'int хаяг', to: '2026-12-24T09:00:00Z' } });
    const b = await make({ customer: `${key} 1000` });
    await go(b.id, { status: 'delivered' });
    const ids = async (q: string) => {
      const r = await api.get(`/v1/orders?${q}`, o);
      expect(r.statusCode).toBe(200);
      return (r.json() as { data: OrderView[] }).data.map((x) => x.id);
    };
    expect(await ids(`q=${key}`)).toEqual([b.id, a.id]);
    expect(await ids(`q=${encodeURIComponent('100%')}`)).toEqual([a.id]);
    expect(await ids(`q=${encodeURIComponent(`№ ${String(a.number)}`)}`)).toContain(a.id);
    expect(await ids(`q=${key}&status=new,in_progress`)).toEqual([a.id]);
    expect(await ids(`q=${key}&missing_location=true`)).toEqual([a.id]);
    expect(await ids(`q=${key}&due_from=2026-12-24T00:00:00Z&due_to=2026-12-25T00:00:00Z`)).toEqual([a.id]);
    const p1 = (await api.get(`/v1/orders?q=${key}&limit=1`, o)).json() as { next_cursor: string; timezone: string };
    expect(p1.timezone).toBe(t.tenant.timezone);
    expect(await ids(`q=${key}&limit=1&after=${p1.next_cursor}`)).toEqual([a.id]);
    expect((await api.get('/v1/orders?status=x', o)).statusCode).toBe(400);
    const s = (await api.get('/v1/orders/summary', o)).json() as { counts: Record<string, number>; missing_location: number };
    expect(s.counts.new).toBeGreaterThan(0);
    expect(s.counts).not.toHaveProperty('delivered');
    expect(s.missing_location).toBeGreaterThan(0);
  });

  it('batch: шалгах горим бичихгүй; external_id-аар шинэчилнэ; буруу мөр байвал юу ч бичихгүй', async () => {
    const [x, y, z] = [randomUUID(), randomUUID(), randomUUID()];
    const items = [
      { external_id: x, customer: 'А', dropoff },
      { external_id: y, customer: 'Б', dropoff },
    ];
    const send = (body: object) => api.post('/v1/orders/batch', o, body);
    const results = (r: { json(): unknown }) => (r.json() as { data: { result: string }[] }).data.map((d) => d.result);
    const dry = await send({ items, validate_only: true });
    expect(dry.statusCode).toBe(200);
    expect(dry.json()).toMatchObject({ data: [{ result: 'created', id: null }, { result: 'created' }] });
    expect(((await api.get(`/v1/orders?external_id=${x}`, o)).json() as { data: unknown[] }).data).toEqual([]);
    expect(results(await send({ items }))).toEqual(['created', 'created']);
    // `customer` өгөөгүй: бүртгэлтэй утга үлдэнэ.
    const again = [{ external_id: x, dropoff }, { external_id: y, customer: 'В', dropoff }, { external_id: z, dropoff }];
    expect(results(await send({ items: again }))).toEqual(['unchanged', 'updated', 'created']);
    const row = async (e: string) => ((await api.get(`/v1/orders?external_id=${e}`, o)).json() as { data: OrderView[] }).data[0];
    expect(await row(x)).toMatchObject({ customer: 'А' });

    await go((await row(x))?.id ?? '', { status: 'in_progress' });
    const bad = await send({ items: [{ external_id: x, dropoff: { address: 'өөр' } }, { external_id: y, customer: 'Г', dropoff }] });
    expect(bad.statusCode).toBe(422);
    expect(bad.json()).toMatchObject({ errors: [{ index: 0, field: 'external_id' }] });
    expect(await row(y)).toMatchObject({ customer: 'В' });
    expect((await send({ items: [{ dropoff: { place_id: randomUUID() } }] })).statusCode).toBe(422);
    // Байршил, цаг өгөөгүй файл: гараар тавьсан нь хэвээр; хаяг өөрчлөгдвөл байршил нь хүчингүй.
    const [bare, moved] = ['int хаяг А', 'int хаяг Б'].map((address) => [{ external_id: randomUUID(), dropoff: { address } }]);
    const code = bare?.[0]?.external_id ?? '';
    await send({ items: bare });
    const at = { ...dropoff, address: 'int хаяг А', to: '2026-12-25T00:00:00.000Z' };
    await api.patch(`/v1/orders/${(await row(code))?.id ?? ''}`, o, { dropoff: at });
    expect(results(await send({ items: bare }))).toEqual(['unchanged']);
    expect(await row(code)).toMatchObject({ dropoff: at });
    await send({ items: [{ external_id: code, dropoff: moved?.[0]?.dropoff }] });
    expect(await row(code)).toMatchObject({ dropoff: { address: 'int хаяг Б', location: null, to: at.to } });
    const twice = randomUUID();
    const dup = await send({ items: [{ external_id: twice, dropoff }, { external_id: twice, dropoff }] });
    expect(dup.json()).toMatchObject({ errors: [{ index: 1, field: 'external_id' }] });
    expect((await send({ items: Array.from({ length: 501 }, () => ({ dropoff })) })).statusCode).toBe(400);
  });

  it('зэрэг үүсгэхэд дугаар давхардахгүй', async () => {
    const made = await Promise.all(Array.from({ length: 8 }, () => make()));
    expect(new Set(made.map((m) => m.number)).size).toBe(8);
  });
});
