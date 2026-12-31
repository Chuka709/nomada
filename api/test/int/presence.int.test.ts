// POST /v1/presence (M01 «Энд хэн байсан бэ»): хүрээнд байсан, хажуугаар өнгөрсөн, хугацаанаас өмнө ирсэн машин; tenant, ACL.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type SeedUnit, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { mergeVisits, type Presence } from '../../src/state/presence.controller';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const [stayed, passed, parked, silent, near] = small.units as [SeedUnit, SeedUnit, SeedUnit, SeedUnit, SeedUnit, ...SeedUnit[]];

// Бусад тестийн файлаас тусдаа цонх.
const FROM = Math.floor((Date.now() - 130 * 86_400_000) / 60_000) * 60_000;
const MIN = 60_000;
const [LAT, LON] = [47.9, 106.9];
/** Зүүн, хойд зүг рүү метрээр. */
const at = (east: number, north = 0): [number, number] => [LAT + north / 110_540, LON + east / (111_320 * Math.cos((LAT * Math.PI) / 180))];
const ts = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
const iso = (m: number): string => new Date(FROM + m * MIN).toISOString();

async function ch(sql: string): Promise<void> {
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST', body: sql, headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' }, signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(await res.text());
}
const row = (t: TenantSeed, u: SeedUnit, minute: number, [lat, lon]: [number, number], quality = 'OK'): string =>
  `('${t.tenant.id}', '${u.id}', '${ts(FROM + minute * MIN)}', '${ts(FROM + minute * MIN + 1000)}', true, ${lat.toFixed(7)}, ${lon.toFixed(7)}, 0, ${String(quality === 'OK')}, '${quality}')`;

let owner: Pool;
let app: TestApp;
let dead: TestApp;
const body = (over: object = {}) => ({ lat: LAT, lon: LON, radius_m: 100, from: iso(0), to: iso(600), ...over });
const find = async (over: object = {}, who = user(small, 'owner')): Promise<Presence[]> => {
  const res = await app.post('/v1/presence', who, body(over));
  expect(res.statusCode).toBe(200);
  const r = res.json() as { data: Presence[]; truncated: boolean };
  expect(r.truncated).toBe(false);
  return r.data;
};
const of = (list: Presence[], u: SeedUnit): Omit<Presence, 'unit_id'>[] => list
    .filter((x) => x.unit_id === u.id)
    .map((x) => ({ arrived_at: x.arrived_at, last_seen_at: x.last_seen_at, passing: x.passing, closest_m: x.closest_m }));

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, has_position, latitude, longitude, speed_kmh, valid, quality) VALUES ${[
    // Ирсэн, хэлбэлзсэн, явсан; хожим дахин ирсэн.
    row(small, stayed, 10, at(-800)), row(small, stayed, 11, at(-40)), row(small, stayed, 12, at(-110)), row(small, stayed, 13, at(20)),
    // Унтаа: гурван цаг чимээгүй ч гарсангүй.
    row(small, stayed, 200, at(25)), row(small, stayed, 201, at(900)), row(small, stayed, 400, at(60)), row(small, stayed, 402, at(900)),
    // Хоёр цэгийн дундуур: 30 м-ийн зайд өнгөрсөн. Завсар нь 10 минут бол таамаглахгүй.
    row(small, passed, 50, at(-300, 30)), row(small, passed, 51, at(300, 30)),
    row(small, passed, 100, at(-300, 30)), row(small, passed, 110, at(300, 30)),
    row(small, parked, -30, at(10)), row(small, parked, 30, at(12)), row(small, parked, 31, at(700)),
    row(small, silent, -120, at(50)),
    row(small, near, 60, at(180)), row(small, near, 61, at(0), 'JUMP'),
    row(medium, stayed, 60, at(0)), row(medium, medium.units[0] as SeedUnit, 60, at(0)),
  ].join(',')}`);
  app = await startApp();
  dead = await startApp({ CLICKHOUSE_URL: 'http://127.0.0.1:1' });
}, 180_000);
afterAll(async () => {
  await app.close();
  await dead.close();
  await ch('TRUNCATE TABLE positions');
  await owner.end();
});

describe('POST /v1/presence', () => {
  it('зогссон, өнгөрсөн, өмнө ирсэн машинууд; хүрээнээс гадуурх ба үсэрсэн цэг орохгүй', async () => {
    const list = await find();
    expect(of(list, stayed)).toEqual([
      { arrived_at: iso(11), last_seen_at: iso(200), passing: false, closest_m: 20 },
      { arrived_at: iso(400), last_seen_at: iso(400), passing: false, closest_m: 60 },
    ]);
    expect(of(list, passed)).toEqual([{ arrived_at: iso(50.5), last_seen_at: iso(50.5), passing: true, closest_m: 30 }]);
    expect(of(list, parked)).toEqual([{ arrived_at: null, last_seen_at: iso(30), passing: false, closest_m: 10 }]);
    expect(of(list, silent)).toEqual([{ arrived_at: null, last_seen_at: iso(-120), passing: false, closest_m: 50 }]);
    expect(of(list, near)).toEqual([]);
    expect(of(await find({ radius_m: 200 }), near)).toHaveLength(1);
    expect(list).toHaveLength(5);
  });

  it('хугацааны хүрээ ба өөр газар', async () => {
    expect((await find({ from: iso(300), to: iso(500) })).map((x) => x.unit_id).sort()).toEqual([stayed.id, silent.id].sort());
    expect(await find({ lat: 45 })).toEqual([]);
  });

  it('ACL: харах эрхгүй машин гарахгүй', async () => {
    const res = await app.get('/v1/states?limit=1000', user(small, 'viewer'));
    const mine = new Set((res.json() as { data: { unit_id: string }[] }).data.map((s) => s.unit_id));
    const all = await find();
    const seen = await find({}, user(small, 'viewer'));
    expect(seen).toEqual(all.filter((x) => mine.has(x.unit_id)));
    expect(seen.length).toBeLessThan(all.length);
  });

  it('буруу оролт 400, нэвтрээгүй 401, эрхгүй 403, түүхийн сан унтарсан 503', async () => {
    const boss = user(small, 'owner');
    for (const bad of [{ lat: 91 }, { radius_m: 10 }, { radius_m: 5001 }, { to: iso(0) }, { to: iso(32 * 1440) }, { from: 'x' }, { extra: 1 }]) {
      expect((await app.post('/v1/presence', boss, body(bad))).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await app.post('/v1/presence', undefined, body())).statusCode).toBe(401);
    expect((await dead.post('/v1/presence', boss, body())).statusCode).toBe(503);
    const viewer = user(small, 'viewer');
    await owner.query(`DELETE FROM role_permissions WHERE role_id = $1 AND permission = 'positions.view'`, [viewer.roleId]);
    try {
      expect((await app.post('/v1/presence', viewer, body())).statusCode).toBe(403);
    } finally {
      await owner.query(`INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES ($1, $2, 'positions.view')`, [small.tenant.id, viewer.roleId]);
    }
  });

  it('нэгтгэл: 5 минутаас бага завсар, машин тус бүрээр', () => {
    const v = (id: string, a: number, b: number, passing = false) => ({ id, a: a * MIN, b: b * MIN, closest: a, passing, opening: false });
    expect(mergeVisits([v('x', 1, 2, true), v('y', 3, 4), v('x', 6, 9), v('x', 20, 21)])).toEqual([
      { ...v('x', 1, 9), closest: 1 }, v('y', 3, 4), v('x', 20, 21),
    ]);
  });
});
