// GET /v1/units/{unit_id}/trips, GET /v1/trips (M01, M09): тооцоо нь тайлангийнх, энд tenant, ACL, хуудаслалт, алдаа.
import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import type { TripPage } from '../../src/history/trips.controller';
import type { TripView } from '../../src/history/trips';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 3) as TenantSeed;
const other = buildSeed().find((s) => s.tenant.id !== t.tenant.id) as TenantSeed;
const user = (login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const [boss, viewer] = [user('owner'), user('viewer')];
// Бусад тестийн цэгтэй давхцахгүй өдөр.
const BASE = Date.UTC(2026, 5, 10);
const MIN = 60_000;
const range = `from=${new Date(BASE).toISOString()}&to=${new Date(BASE + 60 * MIN).toISOString()}`;

let owner: Pool;
let app: TestApp;
let chDown: TestApp;
let mine: string;
let hidden: string;

async function ch(sql: string): Promise<void> {
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST',
    body: sql,
    headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(await res.text());
}
/** 10 мин зогсож, 20 мин явж, 10 мин зогсоно. `ign` — асаалт бүх үед «унтраалттай». */
const rows = (tenant: string, unit: string, lat = 47.9): string[] =>
  Array.from({ length: 40 }, (_, i) => {
    const at = new Date(BASE + i * MIN).toISOString().replace('T', ' ').replace('Z', '');
    const moved = Math.min(Math.max(i - 9, 0), 20);
    const pid = `019b0000-0000-7000-8000-${String(i).padStart(12, '0')}`;
    return `('${tenant}', '${unit}', '${at}', '${at}', 'ok', 'teltonika', '${pid}', 0, true, ${String(lat)}, ${String(106.9 + moved * 0.0134)}, ${moved > 0 && i < 30 ? '60' : '0'}, 90, true, NULL)`;
  });
const COLS =
  'tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id, record_index, has_position, latitude, longitude, speed_kmh, course_deg, valid, ignition';
const get = async (url: string, u = boss): Promise<TripPage> => {
  const r = await app.get(url, u);
  expect(r.statusCode, r.rawPayload.toString()).toBe(200);
  return r.json() as TripPage;
};
const all = async (url: string, u = boss): Promise<TripView[]> => {
  const out: TripView[] = [];
  let after = '';
  for (let i = 0; i < 500; i += 1) {
    const page = await get(`${url}${after}`, u);
    out.push(...page.data);
    if (page.next_cursor === null) return out;
    after = `&after=${page.next_cursor}`;
  }
  throw new Error('хуудас дуусахгүй');
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  [app, chDown] = [await startApp(), await startApp({ CLICKHOUSE_URL: 'http://127.0.0.1:1' })];
  const seen = new Set(((await app.get('/v1/units?limit=1000', viewer)).json() as { data: { id: string }[] }).data.map((x) => x.id));
  const alive = t.units.filter((u) => u.status === 'active');
  mine = alive.find((u) => seen.has(u.id))?.id ?? '';
  hidden = alive.find((u) => !seen.has(u.id))?.id ?? '';
  // Ижил unit_id-тай, өөр байгууллагын мөр: хэзээ ч харагдахгүй.
  await ch(`INSERT INTO positions (${COLS}) VALUES ${[...rows(t.tenant.id, mine), ...rows(t.tenant.id, hidden), ...rows(other.tenant.id, mine, 10)].join(',')}`);
}, 300_000);
afterAll(async () => {
  await app.close();
  await chDown.close();
  await owner.end();
});

it('нэг машин: зогсолт, аялал, зогсолт', async () => {
  const { data, next_cursor } = await get(`/v1/units/${mine}/trips?${range}`);
  expect(next_cursor).toBeNull();
  expect(data.map((x) => [x.kind, x.open_start, x.end_at === null])).toEqual([['stop', true, false], ['trip', false, false], ['stop', false, true]]);
  expect(data.every((x) => x.unit_id === mine && x.start_position.lat === 47.9)).toBe(true);
  expect(data[1]?.distance_km).toBeCloseTo(20, 0);
  expect((await get(`/v1/units/${mine}/trips?${range}&kind=trip`)).data).toEqual([data[1]]);
});

it('хуудаслалт: нэг машинд, бүх машинд давхардалгүй, дутуугүй', async () => {
  const one = (await get(`/v1/units/${mine}/trips?${range}`)).data;
  expect(await all(`/v1/units/${mine}/trips?${range}&limit=1`)).toEqual(one);
  const fleet = await all(`/v1/trips?${range}&limit=1000`);
  expect(fleet.map((x) => x.unit_id)).toEqual([mine, hidden].sort().flatMap((id) => [id, id, id]));
  expect(fleet.filter((x) => x.unit_id === mine)).toEqual(one);
  for (const limit of [1, 2, 3, 4]) expect(await all(`/v1/trips?${range}&limit=${String(limit)}`), String(limit)).toEqual(fleet);
}, 60_000);

it('бүлгийн эрхтэй хүн зөвхөн өөрийн машиныг; бүлгээр шүүнэ', async () => {
  expect(new Set((await all(`/v1/trips?${range}`, viewer)).map((x) => x.unit_id))).toEqual(new Set([mine]));
  expect((await app.get(`/v1/units/${hidden}/trips?${range}`, viewer)).statusCode).toBe(404);
  const { rows: g } = await owner.query<{ group_id: string }>('SELECT group_id FROM unit_group_members WHERE unit_id = $1 LIMIT 1', [mine]);
  const byGroup = await all(`/v1/trips?${range}&group_id=${g[0]?.group_id ?? ''}`);
  expect(byGroup.some((x) => x.unit_id === mine)).toBe(true);
  expect(await all(`/v1/trips?${range}&group_id=00000000-0000-4000-8000-000000000000`)).toEqual([]);
});

it('машины зогсолтын босго үйлчилнэ', async () => {
  await owner.query('UPDATE units SET stop_min_minutes = 30 WHERE id = $1', [mine]);
  try {
    const { data } = await get(`/v1/units/${mine}/trips?${range}`);
    expect(data.map((x) => [x.kind, x.open_start, x.end_at, x.short_stops])).toEqual([['trip', true, null, 2]]);
  } finally {
    await owner.query('UPDATE units SET stop_min_minutes = 5 WHERE id = $1', [mine]);
  }
});

it('буруу хүсэлт 400, ClickHouse унтарвал 503', async () => {
  const long = `from=${new Date(BASE).toISOString()}&to=${new Date(BASE + 32 * 24 * 60 * MIN).toISOString()}`;
  const foreign = Buffer.from(`${hidden}|-1`).toString('base64url');
  for (const q of ['', long, `${range}&kind=x`, `${range}&limit=0`, `${range}&after=zzz`, `${range}&after=${foreign}`]) {
    expect((await app.get(`/v1/units/${mine}/trips?${q}`, boss)).statusCode, q).toBe(400);
  }
  for (const q of ['', long, `${range}&group_id=x`, `${range}&after=zzz`]) expect((await app.get(`/v1/trips?${q}`, boss)).statusCode, q).toBe(400);
  expect((await app.get(`/v1/trips?${range}`)).statusCode).toBe(401);
  for (const url of [`/v1/units/${mine}/trips?${range}`, `/v1/trips?${range}`]) expect((await chDown.get(url, boss)).statusCode).toBe(503);
});
