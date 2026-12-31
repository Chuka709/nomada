// Байршил хуваалцах холбоос (M07, ADR-0054): зочинд юу харагдах, хугацаа, цуцлалт, үүсгэгчийн эрх, захиалгын үе шат, хязгаар.
import type { Pool } from 'pg';
import Redis from 'iovalkey';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type SeedUser, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import type { ShareLink } from '../../src/share/share-links.controller';
import type { SharedLocation } from '../../src/share/shared-location.controller';
import { stateKey } from '../../src/state/state-store';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
const T = t.tenant.id;
const user = (login: string) => t.users.find((x) => x.email.startsWith(`${login}@`)) as SeedUser;
const boss = user('owner');
const disp = user('dispatcher');
let owner: Pool;
let api: TestApp;
let valkey: Redis;
let unit = '';
let unit2 = '';

type Made = ShareLink & { token: string };
const share = async (body: object, u = boss): Promise<Made> => {
  const r = await api.post('/v1/share-links', u, { title: 'Ачаа', hours: 24, ...body });
  expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
  return r.json() as Made;
};
const open = (token: string) => api.post('/v1/shared-location', undefined, { token });
const seen = async (token: string): Promise<SharedLocation> => {
  const r = await open(token);
  expect(r.statusCode, JSON.stringify(r.json())).toBe(200);
  return r.json() as SharedLocation;
};
const list = async (q = '', u = boss): Promise<ShareLink[]> => ((await api.get(`/v1/share-links?${q}`, u)).json() as { data: ShareLink[] }).data;
const order = async (): Promise<string> =>
  ((await api.post('/v1/orders', boss, { customer: 'Нууц хүн', phone: '99112233', dropoff: { address: 'Нууц хаяг', location: { lat: 47.95, lon: 106.95 } } })).json() as { id: string }).id;
/** Захиалгыг `u` машины маршрутад оноож, эхлүүлнэ (`started`). */
const assign = async (o: string, u: string, started: boolean): Promise<string> => {
  const [r] = (await owner.query<{ id: string }>(
    'INSERT INTO routes (tenant_id, unit_id, service_date, start_at) VALUES ($1, $2, current_date, now()) RETURNING id::text AS id', [T, u])).rows;
  const [s] = (await owner.query<{ id: string }>(
    `INSERT INTO route_stops (tenant_id, route_id, position, address, location, eta_arrive_at)
     VALUES ($1, $2, 1, 'x', ST_SetSRID(ST_MakePoint(106.95, 47.95), 4326), CASE WHEN $3 THEN now() + interval '40 minutes' END) RETURNING id::text AS id`, [T, r?.id, started])).rows;
  await owner.query(`UPDATE orders SET route_id = $2, status = 'assigned' WHERE id = $1`, [o, r?.id]);
  await owner.query(`INSERT INTO route_stop_orders (tenant_id, route_id, stop_id, order_id, action) VALUES ($1, $2, $3, $4, 'dropoff')`, [T, r?.id, s?.id, o]);
  // Сүүлд: захиалга оноох trigger маршрутын явцыг өөрөө тооцдог.
  if (started) await owner.query('UPDATE routes SET started_at = now(), eta_at = now() WHERE id = $1', [r?.id]);
  return r?.id ?? '';
};
const cleanup = async (): Promise<void> => {
  await owner.query('DELETE FROM share_links WHERE tenant_id = $1', [T]);
  for (const table of ['order_events', 'route_stop_orders', 'orders', 'routes']) await owner.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [T]);
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
  valkey = new Redis(inject('valkeyUrl'));
  [unit = '', unit2 = ''] = ((await api.get('/v1/units?limit=2', boss)).json() as { data: { id: string }[] }).data.map((u) => u.id);
  const at = new Date().toISOString();
  for (const [id, lat] of [[unit, 47.9], [unit2, 48.5]] as const) {
    await valkey.hset(stateKey(T, id), {
      pos: JSON.stringify({ lat, lon: 106.9, speed_kmh: 61.7, course_deg: 90.4, satellites: 11, ignition: true, device_time: at, server_time: at }), seen_ms: String(Date.now()),
    });
  }
}, 300_000);
beforeEach(cleanup);
afterAll(async () => {
  await cleanup();
  await valkey.del(stateKey(T, unit), stateKey(T, unit2));
  await valkey.quit();
  await runSeed(owner, seedOpts);
  await api.close();
  await owner.end();
});

describe('машины холбоос', () => {
  it('зочинд зөвхөн байршил, чиг, цаг: машин, хурд, бусад мэдээлэл алга; token санд, жагсаалтад үлдэхгүй', async () => {
    const link = await share({ unit_id: unit, title: '  Дархан руу  ' });
    expect(link).toMatchObject({ title: 'Дархан руу', unit: { id: unit }, order: null, state: 'active', opened_at: null, created_by: boss.displayName });
    const r = await open(link.token);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toEqual({
      organization: t.tenant.name, title: 'Дархан руу', expires_at: link.expires_at, phase: 'live', moving: true,
      position: { lat: 47.9, lon: 106.9, course_deg: 90, at: expect.any(String) as string }, destination: null, eta: null,
    });
    const rows = await list(`unit_id=${unit}`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty('token');
    expect(rows[0]?.opened_at).not.toBeNull();
    expect(JSON.stringify((await owner.query('SELECT * FROM share_links')).rows)).not.toContain(link.token.slice(30));
  });

  it('цуцалсан, хугацаа дууссан, буруу, өөр төрлийн token → ижил 410', async () => {
    const [a, b] = [await share({ unit_id: unit }), await share({ unit_id: unit })];
    expect((await api.delete(`/v1/share-links/${a.id}`, boss)).statusCode).toBe(204);
    expect((await api.delete(`/v1/share-links/${a.id}`, boss)).statusCode).toBe(204);
    await owner.query(`UPDATE share_links SET created_at = now() - interval '2 days', expires_at = now() - interval '1 second' WHERE id = $1`, [b.id]);
    const bodies = [];
    for (const token of [a.token, b.token, `${a.token.slice(0, -1)}${a.token.endsWith('A') ? 'B' : 'A'}`, a.token.replace('shr_', 'exp_'), 'x']) {
      const r = await open(token);
      expect(r.statusCode).toBe(410);
      bodies.push((r.json() as { detail?: string; message?: string }).detail ?? (r.json() as { message?: string }).message);
    }
    expect(new Set(bodies).size).toBe(1);
    expect(await list()).toEqual([]);
    expect((await list('state=ended')).map((l) => l.state).sort()).toEqual(['expired', 'revoked']);
  });

  it('үүсгэгчийн эрхээр амьдарна: эрх, бүлэг, хэрэглэгч, модуль, байгууллага хаагдвал зогсоно', async () => {
    const link = await share({ unit_id: unit }, disp);
    expect((await open(link.token)).statusCode).toBe(200);
    const paused = async (off: string, on: string, params: unknown[], listed = true) => {
      await owner.query(off, params);
      try {
        expect((await open(link.token)).statusCode, off).toBe(410);
        if (listed) expect((await list())[0]?.state, off).toBe('paused');
      } finally {
        await owner.query(on, params);
      }
      expect((await open(link.token)).statusCode, on).toBe(200);
    };
    const [role, uid] = [[T, disp.roleId], [T, disp.id]];
    await paused(`DELETE FROM role_permissions WHERE tenant_id = $1 AND role_id = $2 AND permission = 'orders.manage'`,
      `INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES ($1, $2, 'orders.manage')`, role);
    await paused(`UPDATE users SET unit_access = 'groups' WHERE tenant_id = $1 AND id = $2`, `UPDATE users SET unit_access = 'all' WHERE tenant_id = $1 AND id = $2`, uid);
    await paused(`UPDATE users SET status = 'disabled' WHERE tenant_id = $1 AND id = $2`, `UPDATE users SET status = 'active' WHERE tenant_id = $1 AND id = $2`, uid);
    await paused(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, `UPDATE tenants SET status = 'active' WHERE id = $1`, [T], false);
    await paused(`UPDATE tenant_modules SET ends_on = '2020-01-01' WHERE tenant_id = $1 AND module = 'delivery'`,
      `UPDATE tenant_modules SET ends_on = NULL WHERE tenant_id = $1 AND module = 'delivery'`, [T], false);
  });

  it('эрх, оролтын шалгалт, хуудаслалт', async () => {
    expect((await api.get('/v1/share-links', user('viewer'))).statusCode).toBe(403);
    for (const body of [{}, { unit_id: unit, order_id: unit }, { unit_id: unit, title: ' ' }, { unit_id: unit, hours: 0 }, { unit_id: unit, hours: 721 }]) {
      expect((await api.post('/v1/share-links', boss, { title: 'x', hours: 1, ...body })).statusCode, JSON.stringify(body)).toBe(400);
    }
    const ids = [];
    for (let i = 0; i < 3; i++) ids.unshift((await share({ unit_id: unit })).id);
    const got: string[] = [];
    let after = '';
    do {
      const r = (await api.get(`/v1/share-links?limit=2${after && `&after=${after}`}`, boss)).json() as { data: ShareLink[]; next_cursor: string | null };
      got.push(...r.data.map((l) => l.id));
      after = r.next_cursor ?? '';
    } while (after);
    expect(got).toEqual(ids);
  });

  it('нэг холбоосын хурдны хязгаар: 429, Retry-After', async () => {
    const link = await share({ unit_id: unit });
    const codes: number[] = [];
    let retry: unknown;
    // 10 секундийн цонхны зааг дундуур таарч болох тул хоёр цонхны хязгаараас олон.
    for (let i = 0; i < 9 && !codes.includes(429); i++) {
      const rs = await Promise.all(Array.from({ length: 25 }, () => open(link.token)));
      codes.push(...rs.map((r) => r.statusCode));
      retry = rs.find((r) => r.statusCode === 429)?.headers['retry-after'];
    }
    expect(new Set(codes)).toEqual(new Set([200, 429]));
    expect(Number(retry)).toBeGreaterThan(0);
  });
});

describe('захиалгын холбоос', () => {
  it('гарахаас өмнө, хүргэсний дараа байршил үгүй; машин солиход дагана; хаяг, утас, нэр гарахгүй', async () => {
    const o = await order();
    const { token } = await share({ order_id: o, title: 'Захиалга' });
    expect(await seen(token)).toMatchObject({ phase: 'waiting', position: null, eta: null, destination: { lat: 47.95, lon: 106.95 } });

    const first = await assign(o, unit, false);
    expect(await seen(token)).toMatchObject({ phase: 'waiting', position: null });
    await owner.query('UPDATE routes SET started_at = now() WHERE id = $1', [first]);
    expect(await seen(token)).toMatchObject({ phase: 'on_way', moving: true, position: { lat: 47.9 }, eta: null });

    await owner.query(`UPDATE orders SET route_id = NULL, status = 'new' WHERE id = $1`, [o]);
    const second = await assign(o, unit2, true);
    const now = await open(token);
    expect(now.json()).toMatchObject({ phase: 'on_way', position: { lat: 48.5 }, eta: { at: expect.any(String) as string, range: null } });
    expect(JSON.stringify(now.json())).not.toMatch(/Нууц|9911/);
    await owner.query(`UPDATE routes SET eta_at = now() - interval '6 minutes' WHERE id = $1`, [second]);
    expect((await seen(token)).eta).toBeNull();

    await owner.query(`UPDATE route_stops SET arrived_at = now(), arrived_source = 'gps' WHERE route_id = $1`, [second]);
    expect(await seen(token)).toMatchObject({ phase: 'arrived', position: { lat: 48.5 }, eta: null });
    expect((await api.post(`/v1/orders/${o}/status`, boss, { status: 'delivered' })).statusCode).toBe(200);
    expect(await seen(token)).toMatchObject({ phase: 'delivered', position: null, destination: null, moving: false, eta: null });
    expect((await api.post('/v1/share-links', boss, { order_id: o, title: 'x', hours: 1 })).statusCode).toBe(409);
  });

  it('маршрут дууссан бол захиалга хаагдаагүй үлдсэн ч машиныг дагуулахгүй', async () => {
    const o = await order();
    const { token } = await share({ order_id: o });
    const route = await assign(o, unit, true);
    await owner.query(`UPDATE orders SET status = 'in_progress' WHERE id = $1`, [o]);
    expect((await seen(token)).position).not.toBeNull();
    await owner.query('UPDATE routes SET finished_at = now() WHERE id = $1', [route]);
    expect(await seen(token)).toMatchObject({ position: null, moving: false, eta: null });
  });

  it('үүсгэгчид харагдахгүй машинд шилжвэл байршил нуугдана', async () => {
    const o = await order();
    const { token } = await share({ order_id: o }, disp);
    await assign(o, unit, true);
    expect((await seen(token)).position).not.toBeNull();
    await owner.query(`UPDATE users SET unit_access = 'groups' WHERE id = $1`, [disp.id]);
    try {
      expect(await seen(token)).toMatchObject({ phase: 'on_way', position: null, eta: null });
    } finally {
      await owner.query(`UPDATE users SET unit_access = 'all' WHERE id = $1`, [disp.id]);
    }
  });
});
