// Маршрутын явц (ADR-0021 3-р PR): ирэх цаг, хоцрох мэдэгдэл, гараар тэмдэглэх, хуучирсан тооцоо, хурдны засвар.
import { randomUUID } from 'node:crypto';
import { Redis } from 'iovalkey';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createPool } from '../../src/db/pool';
import { loadDispatchEnv } from '../../src/dispatch/dispatch-env';
import { type Dispatcher, startDispatcher } from '../../src/dispatch/dispatcher';
import type { OrderView } from '../../src/orders/orders.controller';
import type { RouteView } from '../../src/routes/routes.controller';
import { buildSeed, type SeedUser, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { stateKey } from '../../src/state/state-store';
import { startApp, type TestApp } from './helpers/app';
import { type FakeValhalla, fakeValhalla } from './helpers/valhalla';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
const boss = t.users.find((x) => x.email.startsWith('owner@')) as SeedUser;
const tenant = t.tenant.id;
const MIN = 60_000;
let api: TestApp;
let owner: Pool;
let valkey: Redis;
let valhalla: FakeValhalla;
let dispatcher: Dispatcher | null = null;
let unit = '';

const env = (x: Record<string, string> = {}) =>
  loadDispatchEnv({
    DISPATCH_DATABASE_URL: inject('dispatchUrl'),
    DISPATCH_PORT: '0',
    DISPATCH_POLL_MS: '50',
    DISPATCH_EVERY_S: '1',
    VALHALLA_URL: valhalla.url,
    VALKEY_URL: inject('valkeyUrl'),
    CLICKHOUSE_URL: inject('clickhouseUrl'),
    REPORTS_CLICKHOUSE_PASSWORD: 'gps_reports_ch_local',
    ...x,
  });
const start = async (): Promise<Dispatcher> => (dispatcher = await startDispatcher(env(), () => undefined));
const place = async (ageMs: number): Promise<void> => {
  const at = Date.now() - ageMs;
  const pos = JSON.stringify({ lat: 47.9, lon: 106.8, device_time: iso(at), server_time: iso(at) });
  await valkey.hset(stateKey(tenant, unit), { pos, device_ms: String(at), seen_ms: String(at) });
};
const iso = (ms: number): string => new Date(ms).toISOString();
const get = async (id: string): Promise<RouteView> => (await api.get(`/v1/routes/${id}`, boss)).json() as RouteView;
/** Цэг бүрийн цонхны төгсгөл; эхлүүлээгүй маршрут. */
const planned = async (...to: (string | undefined)[]): Promise<RouteView> => {
  const stops = [];
  for (const [i, x] of to.entries()) {
    const dropoff = { address: `dispatch ${String(i)}`, location: { lat: 47.9, lon: 106.9 + i / 10 }, ...(x && { to: x }) };
    const o = (await api.post('/v1/orders', boss, { dropoff })).json() as OrderView;
    stops.push({ service_min: 10, orders: [{ order_id: o.id, action: 'dropoff' }] });
  }
  const made = await api.post('/v1/routes', boss, { unit_id: unit, start_at: iso(Date.now()), stops });
  expect(made.statusCode).toBe(201);
  return made.json() as RouteView;
};
const running = async (...to: (string | undefined)[]): Promise<RouteView> => {
  const { id } = await planned(...to);
  expect((await api.post(`/v1/routes/${id}/start`, boss, {})).statusCode).toBe(200);
  return get(id);
};
const visit = (r: RouteView, i: number, arrived_at: string | null, departed_at: string | null = null) =>
  api.put(`/v1/routes/${r.id}/stops/${r.stops[i]?.id ?? ''}/visit`, boss, { arrived_at, departed_at });
const alerts = async (r: RouteView): Promise<{ id: string; rule_name: string; unit_id: string }[]> =>
  (await owner.query<{ id: string; rule_name: string; unit_id: string }>('SELECT id::text, rule_name, unit_id::text FROM alerts WHERE route_id = $1', [r.id])).rows;
const near = (at: string | null | undefined, want: number): void => {
  expect(Math.abs(Date.parse(at ?? '') - want), at ?? 'null').toBeLessThan(20_000);
};
const eventually = (fn: () => Promise<void>) => vi.waitFor(fn, { timeout: 10_000, interval: 100 });

async function clean(): Promise<void> {
  for (const q of ['alert_deliveries', 'alert_actions']) {
    await owner.query(`DELETE FROM ${q} WHERE alert_id IN (SELECT id FROM alerts WHERE tenant_id = $1 AND rule_id IS NULL)`, [tenant]);
  }
  await owner.query('DELETE FROM alerts WHERE tenant_id = $1 AND rule_id IS NULL', [tenant]);
  for (const q of ['order_events', 'route_stop_orders', 'orders', 'routes', 'unit_drive_factors']) {
    await owner.query(`DELETE FROM ${q} WHERE tenant_id = $1`, [tenant]);
  }
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  valkey = new Redis(inject('valkeyUrl'));
  valhalla = await fakeValhalla();
  api = await startApp({ VALHALLA_URL: valhalla.url });
  unit = t.units.find((u) => u.status === 'active')?.id ?? '';
  expect(unit).not.toBe('');
}, 300_000);
beforeEach(async () => {
  valhalla.road = 'ok';
  await place(5_000);
});
afterEach(async () => {
  await dispatcher?.close();
  dispatcher = null;
  await clean();
});
afterAll(async () => {
  await valkey.del(stateKey(tenant, unit));
  await api.close();
  valkey.disconnect();
  valhalla.close();
  await owner.end();
});

describe('dispatch', () => {
  it('үлдсэн цэгүүдийн ирэх цаг; хоцрохыг нэг л удаа мэдэгдэнэ; анхааруулга маршруттайгаа', async () => {
    const r = await running(undefined, iso(Date.now() + 5 * MIN));
    expect(r).toMatchObject({ finished_at: null, eta: { computed_at: null, stale: true, error: null } });
    const d = await start();
    const now = Date.now();
    await eventually(async () => {
      const x = await get(r.id);
      expect(x.eta).toMatchObject({ stale: false, error: null, end_range: null });
      // 500 сек × 1.2 = 10 мин зам, 10 мин зогсолт.
      near(x.stops[0]?.eta?.arrive_at, now + 10 * MIN);
      near(x.stops[1]?.eta?.arrive_at, now + 30 * MIN);
      near(x.eta?.end_at, now + 40 * MIN);
      expect(x.stops.map((s) => s.eta?.late)).toEqual([false, true]);
    });
    await new Promise((done) => setTimeout(done, 2_500));
    const rows = await alerts(r);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ unit_id: unit, rule_name: expect.stringMatching(/^Хоцрохоор байна: 2-р цэгт \d\d:\d\d/) as string });
    const id = rows[0]?.id ?? '';
    const rule = { rule_id: '00000000-0000-0000-0000-000000000000', route_id: r.id };
    const list = (await api.get('/v1/alerts?limit=200', boss)).json() as { data: { id: string }[] };
    expect(list.data.find((a) => a.id === id)).toMatchObject({ ...rule, severity: 'warning' });
    expect((await api.get(`/v1/alerts/${id}`, boss)).json()).toMatchObject({ ...rule, rule_version: 0, match: 'all', conditions: [] });
    const metrics = await (await fetch(`http://127.0.0.1:${String(d.port)}/metrics`)).text();
    expect(metrics).toContain('dispatch_etas_total{result="notified"} 1');
    expect(metrics).toContain('dispatch_active_routes 1');
    expect((await fetch(`http://127.0.0.1:${String(d.port)}/healthz`)).status).toBe(200);
  });

  it('хуучин байршил, унасан зам: сүүлийн тооцоо «хуучирсан» гэж үлдэнэ', async () => {
    const r = await running(undefined);
    await start();
    await eventually(async () => {
      expect((await get(r.id)).eta).toMatchObject({ stale: false });
    });
    const was = (await get(r.id)).stops[0]?.eta?.arrive_at ?? '';
    await place(11 * MIN);
    await eventually(async () => {
      expect(await get(r.id)).toMatchObject({ eta: { stale: true, error: 'position' }, stops: [{ eta: {} }] });
    });
    near((await get(r.id)).stops[0]?.eta?.arrive_at, Date.parse(was));
    await place(1_000);
    valhalla.road = 'down';
    await eventually(async () => {
      expect((await get(r.id)).eta).toMatchObject({ stale: true, error: 'unavailable' });
    });
    valhalla.road = 'none';
    await eventually(async () => {
      expect((await get(r.id)).eta).toMatchObject({ stale: true, error: 'no_route' });
    });
  });

  it('гараар тэмдэглэх: дараалал зөрсөн, дараагийн тооцоо, GPS дарж бичихгүй, арилгах', async () => {
    const r = await running(undefined, undefined);
    const at = iso(Date.now() - 20 * MIN);
    const left = iso(Date.now() - 15 * MIN);
    expect((await visit(r, 1, at, left)).json()).toMatchObject({
      status: 'in_progress',
      stops: [{ arrived: null, out_of_order: false }, { arrived: { at, source: 'user' }, departed: { at: left, source: 'user' }, out_of_order: true, eta: null }],
    });
    await start();
    await eventually(async () => {
      const x = await get(r.id);
      expect(x.stops.map((s) => s.eta !== null)).toEqual([true, false]);
      near(x.eta?.end_at, Date.now() + 20 * MIN);
    });
    const gps = (stop: number, type: string, when: string) =>
      owner.query<{ r: string }>('SELECT app.apply_route_event($1, $2, $3, $4, $5) AS r', [tenant, r.id, r.stops[stop]?.id, type, when]);
    expect((await gps(1, 'arrived', iso(Date.now() - 60 * MIN))).rows[0]?.r).toBe('stale');
    // GPS-ийн ирсэн цаг дээр явсныг нэмж тэмдэглэхэд ирснийх нь эх сурвалж хэвээр.
    await gps(0, 'arrived', at);
    expect((await visit(r, 0, at, left)).json()).toMatchObject({ stops: [{ arrived: { source: 'gps' }, departed: { source: 'user' } }, {}] });
    expect((await visit(r, 0, null)).json()).toMatchObject({ stops: [{ arrived: null, departed: null }, {}] });
  });

  it('буруу тэмдэглэгээ: ирээдүй, урвуу, эхлээгүй, байхгүй цэг', async () => {
    const r = await running(undefined);
    const now = Date.now();
    expect((await visit(r, 0, iso(now + 10 * MIN))).statusCode).toBe(400);
    expect((await visit(r, 0, iso(now - MIN), iso(now - 2 * MIN))).statusCode).toBe(400);
    expect((await visit(r, 0, null, iso(now - MIN))).statusCode).toBe(400);
    expect((await visit({ ...r, stops: [] }, 0, null)).statusCode).toBe(404);
    const missing = await api.put(`/v1/routes/${r.id}/stops/${randomUUID()}/visit`, boss, { arrived_at: null, departed_at: null });
    expect(missing.statusCode).toBe(404);
    expect((await visit(await planned(undefined), 0, iso(now - MIN))).statusCode).toBe(409);
  });

  it('дууссан маршрутын ирэх цаг харагдахгүй', async () => {
    const r = await running(undefined);
    await start();
    await eventually(async () => {
      expect((await get(r.id)).stops[0]?.eta).not.toBeNull();
    });
    await api.post(`/v1/orders/${r.stops[0]?.orders[0]?.order_id ?? ''}/status`, boss, { status: 'delivered' });
    const x = await get(r.id);
    expect(x).toMatchObject({ status: 'done', eta: null, stops: [{ eta: null }] });
    expect(x.finished_at).not.toBeNull();
  });

  it('хурдны засвар: түүхгүй машинд анхдагч; хэмжигдсэн нь төлөвлөлтөд орно', async () => {
    await running(undefined);
    const d = await start();
    await eventually(async () => {
      await d.refreshFactor();
      const { rows } = await owner.query('SELECT factor, trips FROM unit_drive_factors WHERE unit_id = $1', [unit]);
      expect(rows).toEqual([{ factor: 1.2, trips: 0 }]);
    });
    // Арын давталт дуусаагүй бол доорх утгыг анхдагчаар дарж бичнэ.
    await d.close();
    dispatcher = null;
    await owner.query('UPDATE unit_drive_factors SET factor = 1.5 WHERE unit_id = $1', [unit]);
    const r = await running(undefined, undefined);
    expect(r.plan?.drive_s).toBe(750);
    const stops = r.stops.map((s) => ({ orders: s.orders.map(({ order_id, action }) => ({ order_id, action })) }));
    const preview = async (x: object) =>
      ((await api.post('/v1/routes/preview', boss, { start_at: r.start_at, stops, ...x })).json() as RouteView).plan?.drive_s;
    expect(await preview({ route_id: r.id })).toBe(750);
  });

  it('хүснэгтэд шууд эрхтэй login-оор асахгүй', async () => {
    await expect(startDispatcher(env({ DISPATCH_DATABASE_URL: inject('appUrl') }), () => undefined)).rejects.toThrow();
  });
});
