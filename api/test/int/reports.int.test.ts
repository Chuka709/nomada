// Тайлан (M03, ADR-0020): API-аар захиалах → `reports` процесс → ClickHouse → S3 → хуудас, CSV, XLSX. Эрх, хязгаар, цуцлалт.
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { ClickHouseClient } from '../../src/clickhouse/clickhouse-client';
import { createPool } from '../../src/db/pool';
import { readHarsh } from '../../src/reports/harsh-reader';
import { type Reporter, startReporter } from '../../src/reports/reporter';
import { loadReportsEnv } from '../../src/reports/reports-env';
import type { RunView } from '../../src/reports/reports.controller';
import { buildSeed, type SeedUnit, type SeedUser, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
const other = buildSeed().find((s) => s.tenant.id !== t.tenant.id) as TenantSeed;
const user = (login: string): SeedUser => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user('owner');
const limited = user('viewer');
const RUNS = '/v1/reports/runs';
const DAY = '2026-11-02';
/** Байгууллагын цагаар 2026-11-02 08:00 (UTC+8). */
const BASE = Date.parse('2026-11-02T00:00:00Z');

let api: TestApp;
let owner: Pool;
let reporter: Reporter | null = null;
let seen: SeedUnit;
let hidden: SeedUnit;

const env = (x: Record<string, string> = {}) =>
  loadReportsEnv({
    REPORTS_DATABASE_URL: inject('reportsUrl'),
    CLICKHOUSE_URL: inject('clickhouseUrl'),
    REPORTS_CLICKHOUSE_PASSWORD: 'gps_reports_ch_local',
    S3_ENDPOINT: inject('s3Url'),
    S3_CREATE_BUCKET: 'true',
    REPORTS_PORT: '0',
    REPORTS_POLL_MS: '50',
    ...x,
  });
const start = async (x?: Record<string, string>): Promise<Reporter> => {
  reporter = await startReporter(env(x), () => undefined);
  return reporter;
};
async function stop(): Promise<void> {
  await reporter?.close();
  reporter = null;
}

async function ch(sql: string): Promise<void> {
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST',
    body: sql,
    headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(await res.text());
}
/** [секунд, хойш метр, хурд, чанар]. */
type P = [number, number, number, string?];
const insert = async (tenant: string, unit: string, list: P[]): Promise<void> => {
  const rows = list.map(([s, m, v, q = 'OK'], i) => {
    const at = new Date(BASE + s * 1000).toISOString().replace('T', ' ').replace('Z', '');
    return `('${tenant}', '${unit}', '${at}', '${at}', 'ok', 'teltonika', '019c0000-0000-7000-8000-${String(i).padStart(12, '0')}', 0, ${String(i)}, true, ${String(47.9 + m / 111_194.93)}, 106.9, ${String(v)}, 0, ${String(q === 'OK')}, '${q}', NULL)`;
  });
  await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id, record_index,
      dedupe_hash, has_position, latitude, longitude, speed_kmh, course_deg, valid, quality, ignition) VALUES ${rows.join(',')}`);
};

const order = (x: object = {}) => ({ tables: ['trips', 'summary', 'stops'], scope: { unit_ids: [seen.id] }, from_date: DAY, to_date: DAY, ...x });
const create = async (who: SeedUser, x: object = {}): Promise<RunView> => {
  const r = await api.post(RUNS, who, order(x));
  expect(r.statusCode, JSON.stringify(r.json())).toBe(202);
  return r.json() as RunView;
};
const get = async (who: SeedUser, id: string): Promise<RunView> => (await api.get(`${RUNS}/${id}`, who)).json() as RunView;
const until = async (who: SeedUser, id: string, status: string): Promise<RunView> => {
  await vi.waitFor(async () => { expect((await get(who, id)).status).toBe(status); }, { timeout: 20_000, interval: 50 });
  return get(who, id);
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await owner.query(`INSERT INTO app.geo_areas VALUES (1, 'Тайлангийн хороо', ST_MakeEnvelope(106.8, 47.8, 107, 48, 4326))`);
  await owner.query(`UPDATE tenants SET timezone = 'Asia/Ulaanbaatar' WHERE id = $1`, [t.tenant.id]);
  api = await startApp();
  const mine = ((await api.get('/v1/units?limit=1000&fields=id', limited)).json() as { data: { id: string }[] }).data;
  const visible = new Set(mine.map((u) => u.id));
  const alive = t.units.filter((u) => u.status === 'active');
  seen = alive.find((u) => visible.has(u.id)) as SeedUnit;
  hidden = alive.find((u) => !visible.has(u.id)) as SeedUnit;
  // 10 мин зогсоод 1.2 км яваад 10 мин зогсоно; муу чанарын үсрэлт тооцогдохгүй.
  await insert(t.tenant.id, seen.id, [
    [0, 0, 0], [600, 0, 0], [630, 300, 40], [645, 900_000, 90, 'JUMP'], [660, 600, 44], [690, 900, 40], [720, 1200, 0], [1320, 1200, 0],
  ]);
  // Ижил unit_id-тай өөр tenant-ийн мөр: холилдохгүй.
  await insert(other.tenant.id, seen.id, [[0, 0, 100], [3600, 100_000, 100]]);
}, 120_000);
beforeEach(async () => {
  await stop();
  await owner.query('DELETE FROM report_runs');
});
afterAll(async () => {
  await owner.query(`DELETE FROM app.geo_areas WHERE label = 'Тайлангийн хороо'`);
  await stop();
  await api.close();
  await owner.query('DELETE FROM report_runs');
  await owner.query('UPDATE tenants SET timezone = $2 WHERE id = $1', [t.tenant.id, t.tenant.timezone]);
  await owner.end();
});

describe('өмнөх үетэй харьцуулалт', () => {
  it('өмнөх өдрийн гүйлттэй; өмнөх үеийг үр дүнд бичнэ', async () => {
    // Өмнөх өдөр 600 м, энэ өдөр 1200 м.
    const day = 86_400;
    await insert(t.tenant.id, seen.id, [[-day, 0, 0], [600 - day, 0, 0], [630 - day, 300, 40], [660 - day, 600, 0], [1260 - day, 600, 0]]);
    try {
      await start();
      const run = await create(boss, { tables: ['compare'] });
      const done = await until(boss, run.id, 'done');
      expect(done.result?.previous).toEqual({ from_date: '2026-11-01', to_date: '2026-11-01' });
      const page = (await api.get(`${RUNS}/${run.id}/tables/compare`, boss)).json() as { data: (string | number | null)[][] };
      const [km = 0, before = 0, diff, pct, , , trips, beforeTrips, , , note] = page.data[0]?.slice(2) as number[];
      expect(km).toBeCloseTo(1.2, 1);
      expect(before).toBeCloseTo(0.6, 1);
      expect([diff, pct, trips, beforeTrips, note]).toEqual([Math.round((km - before) * 100) / 100, Math.round(((km - before) / before) * 100), 1, 1, null]);
      expect(done.result?.tables[0]?.total?.slice(2, 6)).toEqual([km, before, diff, pct]);
    } finally {
      await ch(`DELETE FROM positions WHERE unit_id = '${seen.id}' AND device_time < '2026-11-01 23:00:00' SETTINGS lightweight_deletes_sync = 2`);
    }
  });
});

describe('нэр, дахин гаргах сонголт', () => {
  it('нэр, хүрээ, хязгаар хадгалагдаж буцна; нэргүй бол null', async () => {
    const zone = (await owner.query<{ id: string }>('SELECT id::text AS id FROM geofences WHERE tenant_id = $1 LIMIT 1', [t.tenant.id])).rows[0]?.id;
    const zones = zone === undefined ? [] : [zone];
    const a = await create(boss, { name: '  Арваннэгдүгээр сар ', tables: ['speeding', 'geofence_visits'], speed_limit_kmh: 60, geofence_ids: zones });
    expect(a).toMatchObject({ name: 'Арваннэгдүгээр сар', order: { scope: { all: false, unit_ids: [seen.id], group_ids: [] }, speed_limit_kmh: 60, geofence_ids: zones } });
    const b = await create(boss, { scope: { all: true } });
    expect(b).toMatchObject({ name: null, order: { scope: { all: true, unit_ids: [], group_ids: [] }, speed_limit_kmh: 80, geofence_ids: [] } });
    const list = ((await api.get(RUNS, boss)).json() as { data: RunView[] }).data;
    expect(list.map((r) => r.name)).toEqual([null, 'Арваннэгдүгээр сар']);
  });
  it('сул зогсолтын норм, үнэ: багана нэмэгдэж, дахин гаргахад хадгалагдана; өөр хүснэгтэд, нормгүй бол үгүй', async () => {
    const fuel = { idle_fuel_lph: 1.5, fuel_price: 3200 };
    const a = await create(boss, { tables: ['engine_hours'], ...fuel });
    expect(a.order).toMatchObject(fuel);
    expect((await create(boss, { tables: ['summary'], ...fuel })).order).toMatchObject({ idle_fuel_lph: null, fuel_price: null });
    expect((await create(boss, { tables: ['engine_hours'], fuel_price: 3200 })).order).toMatchObject({ idle_fuel_lph: null, fuel_price: null });
    await start();
    const table = (await until(boss, a.id, 'done')).result?.tables[0];
    expect(table?.columns.map((x) => x.key)).toEqual(expect.arrayContaining(['idle', 'idle_l', 'idle_cost']));
    const page = (await api.get(`${RUNS}/${a.id}/tables/engine_hours`, boss)).json() as { data: unknown[][] };
    expect(page.data[0]).toHaveLength(table?.columns.length ?? 0);
  });
  it('сонголтгүй хуучин тайланг тухайн үеийн машинаар нь', async () => {
    const a = await create(boss);
    await owner.query(`UPDATE report_runs SET options = '{}' WHERE id = $1`, [a.id]);
    expect((await get(boss, a.id)).order.scope).toEqual({ all: false, unit_ids: [seen.id], group_ids: [] });
    await owner.query(`UPDATE report_runs SET scope_label = 'Бүх машин' WHERE id = $1`, [a.id]);
    expect((await get(boss, a.id)).order.scope).toEqual({ all: true, unit_ids: [], group_ids: [] });
  });
  it('хоосон, урт нэр 400', async () => {
    for (const name of [' ', 'x'.repeat(101)]) expect((await api.post(RUNS, boss, order({ name }))).statusCode).toBe(400);
  });
  it('файлын нэрэнд орж, нэгж нь үр дүнд бичигдэнэ', async () => {
    await start();
    const a = await create(boss, { name: 'Миний тайлан' });
    const done = await until(boss, a.id, 'done');
    expect(done.result?.measures).toEqual({ distance: 'km', volume: 'l' });
    const f = await api.get(`${RUNS}/${a.id}/file?format=xlsx`, boss);
    expect(decodeURIComponent(String(f.headers['content-disposition']))).toContain('Миний тайлан 2026-11-02');
  });
});

describe('загвар', () => {
  const URL = '/v1/reports/templates';
  const body = (x: object = {}) => ({ name: 'Сарын гүйлт', period: 'month', tables: ['summary'], scope: { all: true }, ...x });
  type T = { id: string; name: string; can_edit: boolean; author: string | null };
  const list = async (who: SeedUser): Promise<T[]> => ((await api.get(URL, who)).json() as { data: T[] }).data;
  beforeEach(async () => { await owner.query('DELETE FROM report_templates'); });
  afterAll(async () => { await owner.query('DELETE FROM report_templates'); });

  it('хадгалах, бүгдэд харагдах, зөвхөн зохиогч ба админ өөрчлөх', async () => {
    const r = await api.post(URL, boss, body({ name: '  Сарын гүйлт ' }));
    expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
    const made = r.json() as T;
    expect(made).toMatchObject({ name: 'Сарын гүйлт', period: 'month', speed_limit_kmh: 80, geofence_ids: [], can_edit: true });
    expect(made).toMatchObject({ idle_fuel_lph: null, fuel_price: null });
    const fuel = { idle_fuel_lph: 1.5, fuel_price: 3200 };
    expect((await api.put(`${URL}/${made.id}`, boss, body({ tables: ['engine_hours'], ...fuel }))).json()).toMatchObject(fuel);
    expect(await list(limited)).toMatchObject([{ id: made.id, can_edit: false }]);
    expect((await api.put(`${URL}/${made.id}`, limited, body({ name: 'x' }))).statusCode).toBe(403);
    expect((await api.delete(`${URL}/${made.id}`, limited)).statusCode).toBe(403);

    const own = (await api.post(URL, limited, body({ name: 'Миний' }))).json() as T;
    expect((await api.put(`${URL}/${own.id}`, limited, body({ name: 'Миний 2', period: 'week' }))).json()).toMatchObject({ name: 'Миний 2', period: 'week' });
    expect((await api.put(`${URL}/${own.id}`, limited, body({ name: 'САРЫН ГҮЙЛТ' }))).statusCode).toBe(409);
    expect((await api.delete(`${URL}/${own.id}`, boss)).statusCode).toBe(204);
    expect((await api.delete(`${URL}/${own.id}`, boss)).statusCode).toBe(404);
    expect((await list(boss)).map((x) => x.name)).toEqual(['Сарын гүйлт']);
  });

  it('буруу хүсэлт, хязгаар', async () => {
    for (const x of [{ name: ' ' }, { name: 'x'.repeat(101) }, { period: 'custom' }, { tables: [] }, { tables: ['x'] }, { from_date: DAY }, { speed_limit_kmh: 4 }]) {
      expect((await api.post(URL, boss, body(x))).statusCode, JSON.stringify(x)).toBe(400);
    }
    expect((await api.put(`${URL}/x`, boss, body())).statusCode).toBe(400);
    await owner.query(`INSERT INTO report_templates (tenant_id, name, period, tables, scope)
      SELECT $1, 'T' || g, 'week', '{summary}', '{}' FROM generate_series(1, 199) g`, [t.tenant.id]);
    // Зэрэг хадгалсан ч 200-г давахгүй.
    const codes = await Promise.all(['a', 'b', 'c'].map(async (name) => (await api.post(URL, boss, body({ name }))).statusCode));
    expect(codes.sort()).toEqual([201, 409, 409]);
  });
});

describe('тайлан гаргах', () => {
  it('захиалга → дүн, хуудас, CSV, XLSX', async () => {
    const run = await create(boss);
    expect(run).toMatchObject({ status: 'queued', tables: ['summary', 'trips', 'stops'], units_total: 1, scope_label: seen.name, timezone: 'Asia/Ulaanbaatar' });
    expect((await api.get(`${RUNS}/${run.id}/tables/trips`, boss)).statusCode).toBe(409);
    await start();
    const done = await until(boss, run.id, 'done');
    expect(done.units_done).toBe(1);
    const summary = done.result?.tables[0];
    const of = (key: string) => summary?.total?.[summary.columns.findIndex((c) => c.key === key)];
    expect([of('km'), of('trips'), of('stops'), of('max')]).toEqual([1.2, 1, 2, 44]);

    const page = (await api.get(`${RUNS}/${run.id}/tables/stops`, boss)).json() as { page: number; pages: number; data: unknown[][] };
    expect([page.page, page.pages, page.data.length]).toEqual([1, 1, 2]);
    expect(page.data[0]?.slice(2, 5)).toEqual([BASE, BASE + 600_000, 600_000]);
    expect((await api.get(`${RUNS}/${run.id}/tables/stops?page=2`, boss)).statusCode).toBe(404);
    expect((await api.get(`${RUNS}/${run.id}/tables/daily`, boss)).statusCode).toBe(404);

    const csv = await api.get(`${RUNS}/${run.id}/file?format=csv&table=trips`, boss);
    expect(csv.headers['content-disposition']).toContain("filename*=UTF-8''");
    expect(csv.rawPayload.toString('utf8')).toContain('2026-11-02 08:10:00,2026-11-02 08:12:00,0:02:00,0:00:00,1.2');
    const xlsx = await api.get(`${RUNS}/${run.id}/file?format=xlsx`, boss);
    expect(xlsx.rawPayload.subarray(0, 4).toString('latin1')).toBe('PK\u0003\u0004');
    const pdf = await api.get(`${RUNS}/${run.id}/file?format=pdf`, boss);
    expect([pdf.headers['content-type'], pdf.rawPayload.subarray(0, 5).toString('latin1')]).toEqual(['application/pdf', '%PDF-']);
    expect((await api.get(`${RUNS}/${run.id}/file?format=docx`, boss)).statusCode).toBe(400);
    // Татсан файл бүр үйлдлийн бүртгэлд; буруу хүсэлт орохгүй.
    const log = (await api.get(`/v1/audit-log?action=export&object_id=${run.id}`, boss)).json() as { data: { changes: { field: string; new: unknown }[] }[] };
    expect(log.data).toHaveLength(3);
    expect(log.data[0]).toMatchObject({ actor: { id: boss.id }, object: { type: 'report', name: seen.name } });
    const facts = log.data.map((e) => Object.fromEntries(e.changes.map((c) => [c.field, c.new])));
    expect(facts.map((f) => f.format)).toEqual(['pdf', 'xlsx', 'csv']);
    expect(facts[2]).toMatchObject({ table: done.result?.tables.find((x) => x.key === 'trips')?.title, from_date: run.from_date, to_date: run.to_date, units_total: 1 });
    // Нэг машин, нэг өдөр: харьцуулах график алга.
    expect(done.result).toMatchObject({ charts: [], map: true, pdf: true });
    const map = (await api.get(`${RUNS}/${run.id}/map`, boss)).json() as { units: { id: string; lines: unknown[][]; stops: number[][] }[] };
    expect(map.units.map((u) => [u.id, u.lines.length, u.stops.length])).toEqual([[seen.id, 1, 2]]);
    expect(map.units[0]?.stops[0]).toEqual([106.9, 47.9, BASE, BASE + 600_000]);
    expect(((await api.get(RUNS, boss)).json() as { data: RunView[] }).data.map((r) => r.id)).toEqual([run.id]);

    const metrics = await (await fetch(`http://127.0.0.1:${String(reporter?.port)}/metrics`)).text();
    expect(metrics).toContain('reports_runs_total{result="done"} 1');

    // 30 хоногийн дараа: мөр ч, файл ч үгүй.
    await owner.query(`UPDATE report_runs SET expires_at = now()`);
    expect((await api.get(`${RUNS}/${run.id}`, boss)).statusCode).toBe(404);
    await reporter?.cleanup();
    expect((await owner.query('SELECT 1 FROM report_runs')).rowCount).toBe(0);
  });

  it('хурд, геозон, мото цаг, холболт, үйл явдал, сүүлийн мэдээлэл', async () => {
    const zone = '019c0000-0000-7000-8000-0000000000f1';
    const rule = '019c0000-0000-7000-8000-0000000000d1';
    await owner.query(
      `INSERT INTO geofences (id, tenant_id, name, kind, geometry, radius_m) VALUES ($1, $2, 'Тайлангийн геозон', 'circle', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326), 200)`,
      [zone, t.tenant.id],
    );
    await owner.query(`INSERT INTO alert_rules (id, tenant_id, name, severity, match, conditions, min_duration_s, cooldown_s, all_units, enabled)
      VALUES ($1, $2, 'Тайлангийн дүрэм', 'critical', 'all', '[{"type":"speed","over_kmh":40}]', 0, 0, true, false)`, [rule, t.tenant.id]);
    await owner.query(`INSERT INTO alert_rule_versions (tenant_id, rule_id, version, changed_by, rule) VALUES ($1, $2, 1, $3, '{}') ON CONFLICT DO NOTHING`, [t.tenant.id, rule, boss.id]);
    await owner.query(`INSERT INTO alerts (tenant_id, id, started_at, fired_at, ended_at, rule_id, rule_version, rule_name, severity, unit_id, latitude, longitude, max_speed_kmh, late)
      VALUES ($1, '019c0000-0000-7000-8000-0000000000e1', $2, $2, $3, $4, 1, 'Тайлангийн дүрэм', 'critical', $5, 47.9, 106.9, 44, false)`,
      [t.tenant.id, new Date(BASE + 660_000), new Date(BASE + 720_000), rule, seen.id]);
    try {
      const run = await create(boss, {
        tables: ['speeding', 'geofence_visits', 'engine_hours', 'connection', 'events', 'last_data'], speed_limit_kmh: 39, geofence_ids: [zone, zone],
      });
      await start();
      const done = await until(boss, run.id, 'done');
      expect(done.result?.tables.map((x) => [x.key, x.rows])).toEqual([
        ['speeding', 1], ['geofence_visits', 1], ['engine_hours', 1], ['connection', 2], ['events', 1], ['last_data', 1],
      ]);
      const row = async (table: string) => ((await api.get(`${RUNS}/${run.id}/tables/${table}`, boss)).json() as { data: unknown[][] }).data[0]?.slice(2);
      expect(await row('speeding')).toEqual([BASE + 630_000, BASE + 690_000, 60_000, 39, 44, 36, 0.6, 'Тайлангийн хороо', expect.stringContaining('106.90000')]);
      expect(await row('geofence_visits')).toEqual(['Тайлангийн геозон', BASE, BASE + 630_000, 630_000, 0.3, 'Хугацааны эхэнд дотор байсан']);
      expect((await row('engine_hours'))?.at(-1)).toContain('асаалтын мэдээлэл илгээгээгүй');
      expect(await row('events')).toEqual(['Тайлангийн дүрэм', 'Ноцтой', BASE + 660_000, BASE + 720_000, 60_000, 44, 'Тайлангийн хороо', '47.90000, 106.90000', null, null]);
      expect((await row('last_data'))?.slice(0, 4)).toEqual([BASE + 1_320_000, expect.any(Number), 'Зогссон', BASE + 720_000]);
    } finally {
      await owner.query('DELETE FROM alerts WHERE rule_id = $1', [rule]);
      await owner.query('DELETE FROM alert_rule_versions WHERE rule_id = $1', [rule]);
      await owner.query('DELETE FROM alert_rules WHERE id = $1', [rule]);
      await owner.query('DELETE FROM geofences WHERE id = $1', [zone]);
    }
  });

  it('мэдрэгч: огноотой тохируулга, хүрээ, асаалт, давхардсан бичлэг, өдрийн зааг', async () => {
    const at = (s: number) => new Date(BASE + s * 1000).toISOString().replace('T', ' ').replace('Z', '');
    // [секунд, dedupe_hash, асаалт, бутархай, бүхэл параметр]. 57600 — орон нутгийн шөнө дунд.
    const rows: [number, number, string, string, string][] = [
      [0, 1, 'true', "{'p\\'x':10}", '{}'],
      [0, 1, 'true', "{'p\\'x':10}", '{}'],
      [10, 2, 'true', '{}', "{'mv':20000}"],
      [20, 3, 'true', "{'p\\'x':990}", '{}'],
      [30, 4, 'false', "{'p\\'x':0}", '{}'],
      [40, 5, 'NULL', "{'p\\'x':30}", '{}'],
      [57_599, 6, 'true', "{'p\\'x':40}", '{}'],
      [57_600, 7, 'true', "{'p\\'x':50}", '{}'],
      [57_610, 8, 'true', "{'other':1}", '{}'],
    ];
    const other = '019c0000-0000-7000-8000-0000000000aa';
    const values = rows.map(([s, h, ign, f, i]) => `('${t.tenant.id}', '${other}', '${at(s)}', '${at(s)}', 'ok', 'teltonika', '019c0000-0000-7000-8000-000000000000', 0, ${String(h)}, false, false, '', ${ign}, ${f}, ${i})`);
    await owner.query(`INSERT INTO units (id, tenant_id, name) VALUES ($1, $2, 'Мэдрэгчтэй')`, [other, t.tenant.id]);
    await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id, record_index,
      dedupe_hash, has_position, valid, quality, ignition, params_float, params_int) VALUES ${values.join(',')}`);
    try {
      const cal = (valid_from: string | null, table: object[] = []) => ({ valid_from, valid_min: 0, valid_max: 100, table });
      const make = async (body: object) => {
        const r = await api.post(`/v1/units/${other}/sensors`, boss, body);
        expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
      };
      const sources = [{ param: "p'x" }, { param: 'mv', factor: 0.001 }];
      await make({ name: 'Хүчдэл', kind: 'voltage', unit: 'В', sources, only_ignition_on: true, calibrations: [cal(null)] });
      // Хоёр дахь үе маргаашаас: ижил түүхий утга хоёр дахин.
      await make({ name: 'Түлш', kind: 'fuel_level', unit: 'л', sources, calibrations: [
        cal(null, [{ x: 0, y: 0 }, { x: 20, y: 200 }, { x: 40, y: 240 }]), cal(new Date(BASE + 57_600_000).toISOString(), [{ x: 0, y: 0 }, { x: 100, y: 1000 }]),
      ] });
      await make({ name: 'Байхгүй', kind: 'custom', sources: [{ param: 'none' }] });
      const run = await create(boss, { tables: ['sensors'], scope: { unit_ids: [other] }, to_date: '2026-11-03' });
      await start();
      const done = await until(boss, run.id, 'done');
      const data = ((await api.get(`${RUNS}/${run.id}/tables/sensors`, boss)).json() as { data: unknown[][] }).data.map((r) => r.slice(2));
      expect(data).toEqual([
        ['Хүчдэл', 'В', DAY, 10, 40, null, 10, 25, 40, 4, 2, null],
        ['Хүчдэл', 'В', '2026-11-03', 50, 50, null, 50, 50, 50, 1, 0, null],
        // 10→100, 20→200, 0→0, 30→220, 40→240: дундаж 152.
        ['Түлш', 'л', DAY, 100, 240, 140, 0, 152, 240, 5, 1, null],
        ['Түлш', 'л', '2026-11-03', 500, 500, 0, 500, 500, 500, 1, 0, null],
        ['Байхгүй', null, null, null, null, null, null, null, null, null, null, 'Энэ хугацаанд утга ирээгүй'],
      ]);
      expect(done.result?.sensor_charts.map((c) => [c.sensor, c.avg])).toEqual([['Хүчдэл', [25, 50]], ['Түлш', [152, 500]]]);
      expect((await api.get(`${RUNS}/${run.id}/file?format=pdf`, boss)).statusCode).toBe(200);
    } finally {
      await owner.query('DELETE FROM units WHERE id = $1', [other]);
    }
  });

  it('маршрутын биелэлт: сангийн маршрут ба цэгийн зай, Excel, хуваарь ба эрх', async () => {
    const id = (n: string) => `019c0000-0000-7000-8000-00000000${n}`;
    const at = (s: number) => new Date(BASE + s * 1000);
    const add = async (address: string) =>
      ((await api.post('/v1/orders', boss, { dropoff: { address, from: at(0), to: at(700) } })).json() as { id: string }).id;
    const orders = [await add('А'), await add('Б')];
    await owner.query(`INSERT INTO routes (id, tenant_id, unit_id, service_date, start_at, started_at, plan_version, plan_distance_m, start_name, start_location)
      VALUES ($1, $2, $3, $4, $5, $6, 1, 2000, 'Г', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326))`, [id('0b01'), t.tenant.id, seen.id, DAY, at(0), at(600)]);
    await owner.query(`INSERT INTO route_stops (id, tenant_id, route_id, position, address, location, plan_leg_m, plan_leg_s, plan_arrive_at, plan_leave_at, arrived_at, arrived_source)
      SELECT x.id, $1, $2, x.n, x.a, ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326), 500, 60, x.p, x.p, x.r, 'gps'
        FROM (VALUES ($3::uuid, 1, 'А', $5::timestamptz, $6::timestamptz), ($4::uuid, 2, 'Б', $5, $7)) AS x (id, n, a, p, r)`,
      [t.tenant.id, id('0b01'), id('0c01'), id('0c02'), at(600), at(660), at(720)]);
    await owner.query(`INSERT INTO route_stop_orders VALUES ($1, $2, $3, $5, 'dropoff'), ($1, $2, $4, $6, 'dropoff')`, [t.tenant.id, id('0b01'), id('0c01'), id('0c02'), ...orders]);
    await owner.query(`UPDATE orders SET route_id = $2, status = 'delivered' WHERE tenant_id = $1 AND id = ANY($3)`, [t.tenant.id, id('0b01'), orders]);
    try {
      const run = await create(boss, { tables: ['routes', 'route_stops'], scope: { all: true } });
      await start();
      const done = await until(boss, run.id, 'done');
      expect(done.result?.tables.map((x) => [x.key, x.rows])).toEqual([['routes', 1], ['route_stops', 2]]);
      const rows = async (table: string) => ((await api.get(`${RUNS}/${run.id}/tables/${table}`, boss)).json() as { data: unknown[][] }).data.map((r) => r.slice(2));
      expect(await rows('routes')).toEqual([[DAY, BASE, BASE + 600_000, BASE + 600_000, BASE + 720_000, 2, 1, 1.2, 2, 2, 1, 1, 2, 0, 0, null]]);
      expect((await rows('route_stops')).map((r) => [r[1], r[2], r[6], r[8]])).toEqual([[1, 'А', 1, null], [2, 'Б', 2, 1]]);
      expect((await api.get(`${RUNS}/${run.id}/file?format=xlsx`, boss)).statusCode).toBe(200);
      // `orders.manage`-гүй хүн захиалж чадахгүй, эрх нь хасагдвал бэлэн тайлангаа нээхгүй.
      for (const k of ['routes', 'route_stops']) expect((await api.post(RUNS, limited, order({ tables: ['summary', k] }))).statusCode).toBe(403);
      await owner.query('UPDATE report_runs SET created_by = $2 WHERE id = $1', [run.id, limited.id]);
      expect((await api.get(`${RUNS}/${run.id}/tables/routes`, limited)).statusCode).toBe(403);
      expect((await api.get(`${RUNS}/${run.id}/file?format=pdf`, limited)).statusCode).toBe(403);
    } finally {
      for (const x of ['order_events', 'route_stop_orders', 'orders', 'routes']) await owner.query(`DELETE FROM ${x} WHERE tenant_id = $1`, [t.tenant.id]);
    }
  });

  it('жолоочийн оноолт, чат: ээлж бүрийн гүйлт, мессеж, эрх', async () => {
    const id = (n: string) => `019c0000-0000-7000-8000-00000000${n}`;
    const at = (s: number) => new Date(BASE + s * 1000);
    await owner.query(`INSERT INTO drivers (id, tenant_id, name) VALUES ($2, $1, 'Ээлж А'), ($3, $1, 'Ээлж Б')`, [t.tenant.id, id('0d01'), id('0d02')]);
    await owner.query(`INSERT INTO driver_assignments (tenant_id, driver_id, unit_id, started_at, ended_at, source)
      VALUES ($1, $2, $4, $5, $6, 'manual'), ($1, $3, $4, $6, NULL, 'app')`, [t.tenant.id, id('0d01'), id('0d02'), seen.id, at(0), at(660)]);
    await owner.query('INSERT INTO chat_threads (tenant_id, driver_id, last_seq, last_driver_seq) VALUES ($1, $2, 1, 1)', [t.tenant.id, id('0d02')]);
    await owner.query(`INSERT INTO chat_messages (tenant_id, driver_id, seq, id, sender, body, written_at) VALUES ($1, $2, 1, $3, 'driver', '=1+1 замд', $4)`,
      [t.tenant.id, id('0d02'), id('0e01'), at(700)]);
    try {
      const run = await create(boss, { tables: ['summary', 'driver_score', 'driver_assignments', 'chat'], speed_limit_kmh: 60, scope: { unit_ids: [seen.id] } });
      await start();
      await until(boss, run.id, 'done');
      const rows = async (table: string) => ((await api.get(`${RUNS}/${run.id}/tables/${table}`, boss)).json() as { data: unknown[][] }).data.map((r) => r.slice(2));
      const shifts = await rows('driver_assignments');
      expect(shifts.map((r) => [r[0], r[1], r[2], r[8]])).toEqual([['Ээлж А', BASE, BASE + 660_000, 'Гараар'], ['Ээлж Б', BASE + 660_000, null, 'Аппаас']]);
      expect(shifts.reduce((a, r) => a + Number(r[4]), 0)).toBeCloseTo(Number((await rows('summary'))[0]?.[0]), 1);
      const scores = ((await api.get(`${RUNS}/${run.id}/tables/driver_score`, boss)).json() as { data: unknown[][] }).data;
      expect(scores.map((r) => r[0]).sort()).toEqual(['Ээлж А', 'Ээлж Б']);
      expect(scores.reduce((a, r) => a + Number(r[3]), 0)).toBeCloseTo(Number((await rows('summary'))[0]?.[0]), 1);
      expect(run.order.speed_limit_kmh).toBe(60);
      expect((await rows('chat')).map((r) => r.slice(0, 6))).toEqual([['Ээлж Б', BASE + 700_000, 'Жолооч', '=1+1 замд', null, 'Үгүй']]);
      for (const f of ['pdf', 'xlsx']) expect((await api.get(`${RUNS}/${run.id}/file?format=${f}`, boss)).statusCode).toBe(200);
      for (const k of ['driver_score', 'driver_assignments', 'chat']) expect((await api.post(RUNS, limited, order({ tables: ['summary', k] }))).statusCode).toBe(403);
      await owner.query('UPDATE report_runs SET created_by = $2 WHERE id = $1', [run.id, limited.id]);
      expect((await api.get(`${RUNS}/${run.id}/tables/chat`, limited)).statusCode).toBe(403);
    } finally {
      await owner.query('DELETE FROM drivers WHERE id = ANY($1)', [[id('0d01'), id('0d02')]]);
    }
  });

  it('хэл: `languages` функцтэй байгууллагад захиалагчийнхаар, файлын нэр ч', async () => {
    const staff = 'fa000000-0000-7000-8000-000000000032';
    const title = async (): Promise<unknown[]> => {
      const run = await create(boss);
      const { result } = await until(boss, run.id, 'done');
      const file = await api.get(`${RUNS}/${run.id}/file?format=csv&table=trips`, boss);
      const log = (await api.get(`/v1/audit-log?action=export&object_id=${run.id}`, boss)).json() as { data: { changes: { field: string; new: unknown }[] }[] };
      return [
        result?.language, result?.tables[1]?.title, result?.tables[1]?.columns[0]?.label,
        decodeURIComponent(String(file.headers['content-disposition'])).includes(`''${result?.tables[1]?.title ?? ''} `),
        log.data[0]?.changes.find((c) => c.field === 'table')?.new,
      ];
    };
    await start();
    try {
      await owner.query(`UPDATE users SET language = 'en' WHERE id = $1`, [boss.id]);
      expect(await title()).toEqual(['mn', 'Аялал', 'Машин', true, 'Аялал']);
      await owner.query(`INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES ($1, 'kc-rep-lang', 'rep-lang@staff.test', 'x', 'super_admin') ON CONFLICT DO NOTHING`, [staff]);
      await owner.query(`INSERT INTO tenant_flags (tenant_id, flag, enabled_by) VALUES ($1, 'languages', $2)`, [t.tenant.id, staff]);
      // Үйлдлийн бүртгэлд хэлээс хамаарахгүй ижил нэр.
      expect(await title()).toEqual(['en', 'Trips', 'Vehicle', true, 'Аялал']);
    } finally {
      await owner.query(`DELETE FROM tenant_flags WHERE tenant_id = $1 AND flag = 'languages'`, [t.tenant.id]);
      await owner.query('UPDATE users SET language = NULL WHERE id = $1', [boss.id]);
    }
  });
  it('мэдээлэлгүй өдөр: хоосон хүснэгт', async () => {
    const run = await create(boss, { from_date: '2026-10-01', to_date: '2026-10-02' });
    await start();
    const done = await until(boss, run.id, 'done');
    expect(done.result?.units_without_data).toBe(1);
    expect((await api.get(`${RUNS}/${run.id}/tables/trips`, boss)).json()).toEqual({ page: 1, pages: 1, data: [] });
  });

  it('ClickHouse унтарсан: дараалалд буцаж, дараа нь гарна', async () => {
    const run = await create(boss);
    await start({ CLICKHOUSE_URL: 'http://127.0.0.1:1' });
    await vi.waitFor(async () => {
      const { rows } = await owner.query<{ s: string }>(`SELECT status || attempts || coalesce(error, '') AS s FROM report_runs`);
      expect(rows[0]?.s).toBe('queued1unavailable');
    }, { timeout: 15_000 });
    await stop();
    await owner.query('UPDATE report_runs SET lease_until = now()');
    await start();
    expect((await until(boss, run.id, 'done')).error).toBeNull();
    // 2 дахь оролдлогын файл.
    expect((await api.get(`${RUNS}/${run.id}/file?format=xlsx`, boss)).statusCode).toBe(200);
  });
});

describe('эрх, хязгаар', () => {
  it('бусдын тайлан, харагдахгүй машин', async () => {
    const run = await create(boss, { scope: { unit_ids: [seen.id, hidden.id] } });
    expect(run.units_total).toBe(2);
    expect((await api.get(`${RUNS}/${run.id}`, limited)).statusCode).toBe(404);
    expect((await api.post(`${RUNS}/${run.id}/cancel`, limited)).statusCode).toBe(404);
    expect((await create(limited, { scope: { all: true } })).units_total).toBeLessThan(t.units.length);
    expect((await api.post(RUNS, limited, order({ scope: { unit_ids: [hidden.id] } }))).statusCode).toBe(422);
  });

  it('захиалсны дараа машины эрх хасагдвал бэлэн тайлан нээгдэхгүй', async () => {
    const run = await create(boss, { scope: { unit_ids: [seen.id] } });
    await start();
    await until(boss, run.id, 'done');
    // Захиалагчийг бүлгээр хязгаарласан (бүлэггүй → юу ч харахгүй).
    await owner.query(`UPDATE users SET unit_access = 'groups' WHERE id = $1`, [boss.id]);
    try {
      expect((await api.get(`${RUNS}/${run.id}/tables/trips`, boss)).statusCode).toBe(403);
      expect((await api.get(`${RUNS}/${run.id}/file?format=xlsx`, boss)).statusCode).toBe(403);
    } finally {
      await owner.query(`UPDATE users SET unit_access = 'all' WHERE id = $1`, [boss.id]);
    }
  });

  it('байршил харах эрхгүй: геозон, анхааруулга, сүүлийн байршлыг тайлангаар ч авахгүй', async () => {
    const run = await create(limited, { tables: ['last_data'] });
    await start();
    await until(limited, run.id, 'done');
    const role = await owner.query<{ role_id: string }>(`DELETE FROM role_permissions rp USING users u
      WHERE u.id = $1 AND rp.tenant_id = u.tenant_id AND rp.role_id = u.role_id AND rp.permission = 'positions.view' RETURNING rp.role_id`, [limited.id]);
    expect(role.rows).toHaveLength(1);
    try {
      for (const k of ['geofence_visits', 'events', 'last_data', 'sensors']) {
        expect((await api.post(RUNS, limited, order({ tables: ['summary', k] }))).statusCode).toBe(403);
      }
      expect((await api.get(`${RUNS}/${run.id}/tables/last_data`, limited)).statusCode).toBe(403);
      expect((await api.get(`${RUNS}/${run.id}/file?format=xlsx`, limited)).statusCode).toBe(403);
      expect((await api.get(`${RUNS}/${run.id}/map`, limited)).statusCode).toBe(403);
      expect((await get(limited, run.id)).result?.map).toBe(false);
      await create(limited, { tables: ['summary', 'speeding', 'engine_hours', 'connection'] });
    } finally {
      await owner.query(`INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES ($1, $2, 'positions.view')`, [t.tenant.id, role.rows[0]?.role_id]);
    }
  });

  it('буруу хүсэлт', async () => {
    const status = async (x: object) => (await api.post(RUNS, boss, order(x))).statusCode;
    expect(await status({ tables: [] })).toBe(400);
    expect(await status({ tables: ['x'] })).toBe(400);
    expect(await status({ from_date: '2026-11-31' })).toBe(400);
    expect(await status({ from_date: '2026-11-03' })).toBe(400);
    expect(await status({ from_date: '2026-08-01' })).toBe(422);
    expect(await status({ scope: { unit_ids: [other.units[0]?.id] } })).toBe(422);
    expect(await status({ speed_limit_kmh: 4 })).toBe(400);
    expect(await status({ speed_limit_kmh: 80.5 })).toBe(400);
    const foreign = await owner.query<{ id: string }>('SELECT id FROM geofences WHERE tenant_id = $1 LIMIT 1', [other.tenant.id]);
    expect(await status({ tables: ['geofence_visits'], geofence_ids: [foreign.rows[0]?.id] })).toBe(422);
    expect((await api.get(`${RUNS}/x`, boss)).statusCode).toBe(400);
  });

  it('дараалалд 20-оос олон орохгүй, зэрэг илгээсэн ч', async () => {
    const codes = await Promise.all(Array.from({ length: 23 }, async () => (await api.post(RUNS, boss, order())).statusCode));
    expect(codes.filter((c) => c === 202)).toHaveLength(20);
    expect(codes.filter((c) => c === 429)).toHaveLength(3);
  });

  it('цуцлах: дараалалд байхад, дууссаны дараа 409', async () => {
    const run = await create(boss);
    expect(((await api.post(`${RUNS}/${run.id}/cancel`, boss)).json() as RunView).status).toBe('cancelled');
    expect((await api.post(`${RUNS}/${run.id}/cancel`, boss)).statusCode).toBe(409);
  });
});

/** Төхөөрөмжийн мэдэгдсэн огцом үйлдэл: бусад дохиотой хамт, давхардсан мөр, өөр машины. */
it('огцом үйлдлийг ClickHouse-оос', async () => {
  const [one, two] = ['019c0000-0000-7000-8000-0000000000b1', '019c0000-0000-7000-8000-0000000000b2'];
  const row = (u: string, s: number, alarm: string): string => {
    const at = new Date(BASE + s * 1000).toISOString().replace('T', ' ').replace('Z', '');
    return `('${t.tenant.id}', '${u}', '${at}', '${at}', 'ok', 'teltonika', '${u}', 0, ${String(s)}, false, false, '', {'alarm':'${alarm}'})`;
  };
  await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id, record_index,
    dedupe_hash, has_position, valid, quality, params_str) VALUES ${[
      row(one, 10, 'hardBraking'), row(one, 10, 'hardBraking'), row(one, 5, 'sos,hardAcceleration,hardCornering'), row(one, 20, 'sos'), row(one, 90, 'hardBraking'), row(two, 6, 'hardBraking'),
    ].join(',')}`);
  const c = new ClickHouseClient({ url: inject('clickhouseUrl'), database: 'gps', user: 'gps_reports', password: 'gps_reports_ch_local', timeoutMs: 10_000 });
  const got = await readHarsh(c)(t.tenant.id, one, BASE, BASE + 60_000, AbortSignal.timeout(10_000));
  expect([[...got.t], [...got.kind]]).toEqual([[BASE + 5000, BASE + 10_000], [5, 2]]);
});
