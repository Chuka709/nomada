// Тайлан (M03, ADR-0020): API-аар захиалах → `reports` процесс → ClickHouse → S3 → хуудас, CSV, XLSX. Эрх, хязгаар, цуцлалт.
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createPool } from '../../src/db/pool';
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
  await stop();
  await api.close();
  await owner.query('DELETE FROM report_runs');
  await owner.query('UPDATE tenants SET timezone = $2 WHERE id = $1', [t.tenant.id, t.tenant.timezone]);
  await owner.end();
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
    expect((await api.get(`${RUNS}/${run.id}/file?format=pdf`, boss)).statusCode).toBe(400);
    expect(((await api.get(RUNS, boss)).json() as { data: RunView[] }).data.map((r) => r.id)).toEqual([run.id]);

    const metrics = await (await fetch(`http://127.0.0.1:${String(reporter?.port)}/metrics`)).text();
    expect(metrics).toContain('reports_runs_total{result="done"} 1');

    // 30 хоногийн дараа: мөр ч, файл ч үгүй.
    await owner.query(`UPDATE report_runs SET expires_at = now()`);
    expect((await api.get(`${RUNS}/${run.id}`, boss)).statusCode).toBe(404);
    await reporter?.cleanup();
    expect((await owner.query('SELECT 1 FROM report_runs')).rowCount).toBe(0);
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

  it('буруу хүсэлт', async () => {
    const status = async (x: object) => (await api.post(RUNS, boss, order(x))).statusCode;
    expect(await status({ tables: [] })).toBe(400);
    expect(await status({ tables: ['x'] })).toBe(400);
    expect(await status({ from_date: '2026-11-31' })).toBe(400);
    expect(await status({ from_date: '2026-11-03' })).toBe(400);
    expect(await status({ from_date: '2026-08-01' })).toBe(422);
    expect(await status({ scope: { unit_ids: [other.units[0]?.id] } })).toBe(422);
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
