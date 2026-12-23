// /v1/routes (M07, ADR-0021 2-р PR): төлөвлөх, оноох, дараалал, төлөв, машины ACL, замын үйлчилгээ унасан үе.
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createPool } from '../../src/db/pool';
import type { OrderView } from '../../src/orders/orders.controller';
import type { RouteView } from '../../src/routes/routes.controller';
import { buildSeed, type SeedUser, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';
import { type FakeValhalla, fakeValhalla } from './helpers/valhalla';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
let api: TestApp;
let owner: Pool;
let valhalla: FakeValhalla;
const boss = t.users.find((x) => x.email.startsWith('owner@')) as SeedUser;
// Бүлгийн эрхтэй диспетчер: зөвхөн өөрийн бүлгийн машин.
const limited: SeedUser = { ...(t.users.find((x) => x.email.startsWith('dispatcher@')) as SeedUser) };
let mine = '';
let other = '';
let hidden = '';

const order = async (lon: number, body: object = {}): Promise<OrderView> => {
  const r = await api.post('/v1/orders', boss, { dropoff: { address: `int ${String(lon)}`, location: { lat: 47.9, lon } }, ...body });
  expect(r.statusCode).toBe(201);
  return r.json() as OrderView;
};
const drop = (...o: OrderView[]) => ({ orders: o.map((x) => ({ order_id: x.id, action: 'dropoff' })) });
const pick = (...o: OrderView[]) => ({ orders: o.map((x) => ({ order_id: x.id, action: 'pickup' })) });
const START = '2026-12-24T01:00:00.000Z';
const body = (stops: object[], more: object = {}) => ({ unit_id: mine, start_at: START, stops, ...more });
const create = async (stops: object[], more: object = {}): Promise<RouteView> => {
  const r = await api.post('/v1/routes', boss, body(stops, more));
  expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
  return r.json() as RouteView;
};
const keep = (r: RouteView) =>
  r.stops.map((s) => ({ id: s.id, service_min: s.service_min, orders: s.orders.map(({ order_id, action }) => ({ order_id, action })) }));
const status = (id: string, b: object) => api.post(`/v1/orders/${id}/status`, boss, b);
const getOrder = async (id: string, u = boss) => (await api.get(`/v1/orders/${id}`, u)).json() as OrderView & { events: Record<string, unknown>[] };

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  valhalla = await fakeValhalla();
  api = await startApp({ VALHALLA_URL: valhalla.url });
  const units = async (sql: string) =>
    (await owner.query<{ id: string }>(sql, [t.tenant.id, limited.id])).rows.map((r) => r.id);
  await owner.query(`UPDATE users SET unit_access = 'groups' WHERE tenant_id = $1 AND id = $2`, [t.tenant.id, limited.id]);
  await owner.query('DELETE FROM user_unit_groups WHERE tenant_id = $1 AND user_id = $2', [t.tenant.id, limited.id]);
  await owner.query(
    `INSERT INTO user_unit_groups (tenant_id, user_id, group_id)
     SELECT tenant_id, $2, group_id FROM unit_group_members WHERE tenant_id = $1 GROUP BY 1, 3 HAVING count(*) > 1 ORDER BY 3 LIMIT 1`,
    [t.tenant.id, limited.id],
  );
  const seen = `SELECT m.unit_id::text AS id FROM unit_group_members m JOIN user_unit_groups g USING (tenant_id, group_id)
                 JOIN units u ON u.id = m.unit_id AND u.status <> 'deleted' WHERE m.tenant_id = $1 AND g.user_id = $2`;
  [mine = '', other = ''] = await units(`${seen} ORDER BY 1 LIMIT 2`);
  const tree = (await api.get('/v1/units?limit=500', limited)).json() as { data: { id: string }[] };
  const visible = new Set(tree.data.map((u) => u.id));
  hidden = (await units(`SELECT id::text AS id FROM units WHERE tenant_id = $1 AND status = 'active' AND $2::uuid IS NOT NULL ORDER BY 1`)).find((id) => !visible.has(id)) ?? '';
  expect([mine, other, hidden].every((x) => x !== '')).toBe(true);
}, 300_000);
beforeEach(() => {
  valhalla.road = 'ok';
});
afterAll(async () => {
  const id = [t.tenant.id];
  await owner.query('DELETE FROM order_events WHERE tenant_id = $1', id);
  await owner.query('DELETE FROM route_stop_orders WHERE tenant_id = $1', id);
  await owner.query('DELETE FROM orders WHERE tenant_id = $1', id);
  await owner.query('DELETE FROM routes WHERE tenant_id = $1', id);
  await owner.query('DELETE FROM user_unit_groups WHERE tenant_id = $1 AND user_id = $2', [t.tenant.id, limited.id]);
  // Seed нь харах хүрээг сэргээдэггүй: дараагийн файлууд диспетчерийг бүх машинтай гэж үздэг.
  await owner.query(`UPDATE users SET unit_access = 'all' WHERE tenant_id = $1 AND id = $2`, [t.tenant.id, limited.id]);
  await runSeed(owner, seedOpts);
  await api.close();
  valhalla.close();
  await owner.end();
});

describe('/v1/routes', () => {
  it('үүсгэх: цэгийн хуулбар, төлөвлөсөн цаг, захиалга оноогдоно, өдрийн жагсаалт', async () => {
    const pickup = { address: 'int агуулах', location: { lat: 47.9, lon: 106.8 } };
    const a = await order(106.9, { pickup, weight_kg: 100 });
    const late = { address: 'int 107', location: { lat: 47.9, lon: 107 }, to: '2026-12-24T01:15:00Z' };
    const b = await order(107, { dropoff: late });
    const start = { name: 'Грааш', location: { lat: 47.9, lon: 106.7 } };
    const r = await create([pick(a), { ...drop(a), service_min: 0 }, drop(b)], { start, return_to_start: true, note: 'Яаралтай' });
    expect(r).toMatchObject({
      unit: { id: mine }, date: '2026-12-24', status: 'planned', start, note: 'Яаралтай', version: 1, plan_error: null,
      plan: { distance_m: 20_000, drive_s: 2400, end_at: '2026-12-24T02:00:00.000Z' },
      stops: [
        { address: 'int агуулах', radius_m: 200, service_min: 10, plan: { arrive_at: '2026-12-24T01:10:00.000Z', leave_at: '2026-12-24T01:20:00.000Z', late: false }, orders: [{ action: 'pickup', number: a.number, weight_kg: 100 }] },
        { plan: { arrive_at: '2026-12-24T01:30:00.000Z' } },
        { window: { from: null, to: '2026-12-24T01:15:00.000Z' }, plan: { late: true } },
      ],
    });
    expect(r.plan?.path?.at(0)).toEqual([106.7, 47.9]);
    expect(await getOrder(a.id)).toMatchObject({
      status: 'assigned', route: { id: r.id, date: '2026-12-24', unit_id: mine },
      events: [{ to_status: 'assigned', changes: { route: [null, { unit_id: mine, unit: r.unit.name, date: '2026-12-24' }] } }, {}],
    });
    const list = (d: string) => api.get(`/v1/routes?date=${d}`, boss);
    expect(((await list('2026-12-24')).json() as { data: RouteView[] }).data.map((x) => x.id)).toContain(r.id);
    expect((await list('2026-12-25')).json()).toEqual({ data: [], next_cursor: null });
  });

  it('урьдчилан тооцоход юу ч хадгалахгүй', async () => {
    const [a, b] = [await order(106.9), await order(107)];
    const r = await api.post('/v1/routes/preview', boss, { start_at: START, stops: [drop(a), drop(b)] });
    expect(r.json()).toMatchObject({ plan: { distance_m: 5000 }, plan_error: null, stops: [{ plan: { leg_m: 0 } }, { plan: { leg_m: 5000 } }] });
    expect((await getOrder(a.id)).status).toBe('new');
  });

  it('засах: эрэмбэ, хасах, нэмэх, машин солих; хуучин хувилбар → 409', async () => {
    const [a, b, c] = [await order(106.9), await order(107), await order(107.1)];
    const r = await create([drop(a), drop(b)]);
    const [first, second] = keep(r);
    const next = body([drop(c), second as object], { version: 1, unit_id: other });
    const put = await api.put(`/v1/routes/${r.id}`, boss, next);
    expect(put.json()).toMatchObject({ version: 2, unit: { id: other }, stops: [{ orders: [{ order_id: c.id }] }, { id: second?.id }] });
    expect(await getOrder(a.id)).toMatchObject({ status: 'new', route: null });
    expect((await getOrder(b.id)).events.map((e) => e.to_status)).toEqual(['assigned', 'new', 'assigned', null]);
    expect((await api.put(`/v1/routes/${r.id}`, boss, next)).statusCode).toBe(409);
    const stolen = body([{ ...first, orders: drop(b).orders }], { version: 2 });
    expect((await api.put(`/v1/routes/${r.id}`, boss, stolen)).statusCode).toBe(400);
  });

  it('байгаа цэгт бүртгэлтэй газрын захиалга нэмбэл радиус нь томорно; цуцалсны цонх тооцогдохгүй', async () => {
    const [a, b] = [await order(106.9), await order(107, { dropoff: { address: 'int цонх', location: { lat: 47.9, lon: 107 }, to: '2026-12-24T01:01:00Z' } })];
    const r = await create([drop(a), drop(b)]);
    expect(r.stops[1]?.plan?.late).toBe(true);
    await status(b.id, { status: 'cancelled' });
    expect(((await api.get(`/v1/routes/${r.id}`, boss)).json() as RouteView).stops[1]).toMatchObject({ window: { to: null }, plan: { late: false } });
    const made = await api.post('/v1/places', boss, { name: `int ${randomUUID()}`, location: { lat: 47.9, lon: 106.9 }, radius_m: 700 });
    expect(made.statusCode).toBe(201);
    const place = made.json() as { id: string };
    try {
      const c = await order(106.9, { dropoff: { place_id: place.id } });
      const [first, second] = keep(r);
      const put = await api.put(`/v1/routes/${r.id}`, boss, body([{ ...first, orders: drop(a, c).orders }, second as object], { version: 1 }));
      expect(put.json()).toMatchObject({ stops: [{ id: first?.id, radius_m: 700 }, { radius_m: 200 }] });
    } finally {
      await api.delete(`/v1/places/${place.id}`, boss);
    }
  });

  it('буруу оролт: давхардал, дараалал, байршилгүй, хол цэг, өөр маршрутын захиалга', async () => {
    const pickup = { address: 'int а', location: { lat: 47.9, lon: 106.8 } };
    const [a, b] = [await order(106.9, { pickup }), await order(107)];
    const blank = await order(1, { dropoff: { address: 'int хаана' } });
    const post = async (b: object) => (await api.post('/v1/routes', boss, b)).statusCode;
    for (const s of [[drop(a), pick(a)], [drop(a)], [drop(b), drop(b)], [drop(blank)], [pick(a), drop(a, b)], [], [{ orders: [] }], [{ orders: [{ order_id: randomUUID(), action: 'dropoff' }] }]]) {
      expect(await post(body(s)), JSON.stringify(s)).toBe(400);
    }
    expect(await post(body([drop(b)], { return_to_start: true }))).toBe(400);
    expect(await post(body([drop(b)], { unit_id: randomUUID() }))).toBe(400);
    await create([drop(b)]);
    expect(await post(body([drop(b)]))).toBe(409);
    // Татгалзсан маршрутууд ул мөр үлдээгээгүй.
    expect((await getOrder(a.id)).status).toBe('new');
  });

  it('эхлүүлэх, гүйцэтгэх: замд гарсныг хасахгүй, устгахгүй; амжилтгүй нь түүхэнд үлдэнэ', async () => {
    const [a, b, c] = [await order(106.9), await order(107), await order(107.1)];
    const r = await create([drop(a), drop(b)]);
    const path = `/v1/routes/${r.id}`;
    // Оноосон үед хаягийг чимээгүй солихгүй, ачаа, цагийг болно.
    expect((await api.patch(`/v1/orders/${a.id}`, boss, { dropoff: { address: 'int өөр' } })).statusCode).toBe(409);
    expect((await api.patch(`/v1/orders/${a.id}`, boss, { weight_kg: 5, dropoff: { address: a.dropoff.address, to: START } })).statusCode).toBe(200);
    expect((await api.post(`${path}/start`, boss, {})).json()).toMatchObject({ status: 'in_progress' });
    expect((await api.post(`${path}/start`, boss, {})).statusCode).toBe(409);
    expect((await api.delete(path, boss)).statusCode).toBe(409);
    const [first, second] = keep(r);
    const put = (stops: unknown[], more = {}) => api.put(path, boss, body(stops as object[], { version: 1, ...more }));
    expect((await put([first])).statusCode).toBe(409);
    expect((await put([first, second], { unit_id: other })).statusCode).toBe(409);
    await status(a.id, { status: 'failed', reason: 'absent' });
    await status(b.id, { status: 'delivered' });
    expect((await api.get(path, boss)).json()).toMatchObject({ status: 'done' });
    await status(a.id, { status: 'new' });
    const again = await create([drop(a)], { unit_id: other });
    expect((await api.get(path, boss)).json()).toMatchObject({
      status: 'done', stops: [{ orders: [{ order_id: a.id, status: 'failed' }] }, { orders: [{ status: 'delivered' }] }],
    });
    expect(again.stops[0]?.orders[0]).toMatchObject({ order_id: a.id, status: 'assigned' });
    // Дууссан цэгүүдээ хадгалаад шинэ захиалга нэмж болно; өөр маршрутын захиалга хөдлөхгүй.
    expect((await put([first, second, drop(c)])).json()).toMatchObject({ version: 2, status: 'in_progress' });
    expect((await getOrder(a.id)).route?.id).toBe(again.id);
  });

  it('устгах: захиалгууд чөлөөлөгдөнө, цуцалсан нь цуцалсан хэвээр', async () => {
    const [a, b] = [await order(106.9), await order(107)];
    const r = await create([drop(a), drop(b)]);
    await status(b.id, { status: 'cancelled' });
    expect((await api.delete(`/v1/routes/${r.id}`, boss)).statusCode).toBe(204);
    expect((await api.get(`/v1/routes/${r.id}`, boss)).statusCode).toBe(404);
    expect(await getOrder(a.id)).toMatchObject({ status: 'new', route: null });
    expect(await getOrder(b.id)).toMatchObject({ status: 'cancelled', route: null });
  });

  it('машины ACL: харагдахгүй машины маршрут, захиалга 404; тийм машинд оноохгүй', async () => {
    const [a, b, free] = [await order(106.9), await order(107), await order(107.1)];
    const secret = await create([drop(a)], { unit_id: hidden });
    const shared = await create([drop(b)]);
    const u = limited;
    const path = `/v1/routes/${secret.id}`;
    const codes = [
      await api.get(path, u), await api.put(path, u, body([drop(a)], { version: 1 })), await api.delete(path, u),
      await api.post(`${path}/start`, u, {}), await api.post(`${path}/plan`, u, {}),
      await api.put(`${path}/stops/${secret.stops[0]?.id ?? ''}/visit`, u, { arrived_at: null, departed_at: null }), await api.get(`/v1/orders/${a.id}`, u),
      await api.patch(`/v1/orders/${a.id}`, u, { note: 'x' }), await api.post(`/v1/orders/${a.id}/status`, u, { status: 'cancelled' }),
      await api.post('/v1/routes/preview', u, { route_id: secret.id, start_at: START, stops: [drop(a)] }),
    ].map((r) => r.statusCode);
    expect(codes).toEqual(codes.map(() => 404));
    expect((await api.post('/v1/routes/preview', u, { start_at: START, stops: [drop(a)] })).statusCode).toBe(400);
    expect((await api.post('/v1/routes', u, body([drop(free)], { unit_id: hidden }))).statusCode).toBe(400);
    const ids = async (p: string) => ((await api.get(p, u)).json() as { data: { id: string }[] }).data.map((x) => x.id);
    const routes = await ids('/v1/routes?date=2026-12-24&limit=200');
    expect([routes.includes(shared.id), routes.includes(secret.id)]).toEqual([true, false]);
    const orders = await ids('/v1/orders?limit=1000');
    expect([orders.includes(b.id), orders.includes(free.id), orders.includes(a.id)]).toEqual([true, true, false]);
    // Чөлөөлөгдсөний дараа захиалга харагдана, гэхдээ аль машинд байсан нь үгүй.
    await api.delete(path, boss);
    const seen = await getOrder(a.id, u);
    expect(seen.events[0]).toMatchObject({ changes: { route: [{ date: '2026-12-24' }, null] } });
    expect(JSON.stringify(seen)).not.toContain(secret.unit.name);
  });

  it('эрхгүй хүн 403', async () => {
    const v = t.users.find((x) => x.email.startsWith('viewer@')) as SeedUser;
    const id = randomUUID();
    expect((await api.get('/v1/routes?date=2026-12-24', v)).statusCode).toBe(403);
    for (const p of ['', '/preview', `/${id}/start`, `/${id}/plan`]) expect((await api.post(`/v1/routes${p}`, v, {})).statusCode).toBe(403);
    expect((await api.put(`/v1/routes/${id}/stops/${id}/visit`, v, {})).statusCode).toBe(403);
    expect((await api.get(`/v1/routes/${id}`, v)).statusCode).toBe(403);
    expect((await api.put(`/v1/routes/${id}`, v, {})).statusCode).toBe(403);
    expect((await api.delete(`/v1/routes/${id}`, v)).statusCode).toBe(403);
  });

  it('замын үйлчилгээ унасан ч маршрут хадгалагдаж, дараа нь тооцно; 20-оос олон цэг', async () => {
    valhalla.road = 'down';
    const many = await Promise.all(Array.from({ length: 25 }, (_, i) => order(106 + i / 10)));
    const r = await create(many.map((o) => drop(o)));
    expect(r).toMatchObject({ plan: null, plan_error: 'unavailable', stops: Array.from({ length: 25 }, () => ({ plan: null })) });
    valhalla.road = 'none';
    expect((await api.post(`/v1/routes/${r.id}/plan`, boss, {})).json()).toMatchObject({ plan: null, plan_error: 'no_route' });
    valhalla.road = 'ok';
    const ok = (await api.post(`/v1/routes/${r.id}/plan`, boss, {})).json() as RouteView;
    expect(ok).toMatchObject({ plan_error: null, version: 1, plan: { distance_m: 24 * 5000 } });
    expect(ok.stops.every((s) => s.plan)).toBe(true);
  });

  it('төлөв солих нь маршрутыг захиалгаас түрүүлж түгжинэ: зэрэг засвартай түгжирэхгүй', async () => {
    const a = await order(106.9);
    const r = await create([drop(a)]);
    const editor = await owner.connect();
    try {
      await editor.query('BEGIN');
      await editor.query('SELECT 1 FROM routes WHERE id = $1 FOR UPDATE', [r.id]);
      const change = status(a.id, { status: 'accepted' });
      await vi.waitFor(async () => {
        const { rows } = await owner.query(`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND state = 'active'`);
        expect(rows.length).toBeGreaterThan(0);
      }, 5_000);
      // Захиалга нь чөлөөтэй: засвар үргэлжилж чадна.
      await editor.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE NOWAIT', [a.id]);
      await editor.query('COMMIT');
      expect((await change).statusCode).toBe(200);
    } finally {
      await editor.query('ROLLBACK');
      editor.release();
    }
  });
});
