// Дүрмийг өнгөрсөн хугацаанд дахин тооцох (M02): API → `reports` процесс → ClickHouse → анхааруулга. Эрх, хязгаар, цуцлалт.
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { RecomputeView } from '../../src/alerts/alert-recompute.controller';
import { createPool } from '../../src/db/pool';
import { type Reporter, startReporter } from '../../src/reports/reporter';
import { loadReportsEnv } from '../../src/reports/reports-env';
import { buildSeed, type SeedUnit, type SeedUser, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
const user = (login: string): SeedUser => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user('owner');
const viewer = user('viewer');
/** Бусад тестийн файлын цэгээс хол: 20 хоногийн өмнө. */
const BASE = Math.floor(Date.now() / 60_000) * 60_000 - 20 * 86_400_000;
const at = (s: number): string => new Date(BASE + s * 1000).toISOString();

let api: TestApp;
let owner: Pool;
let reporter: Reporter | null = null;
let unit: SeedUnit;

const start = async (x: Record<string, string> = {}): Promise<Reporter> => {
  reporter = await startReporter(
    loadReportsEnv({
      REPORTS_DATABASE_URL: inject('reportsUrl'),
      CLICKHOUSE_URL: inject('clickhouseUrl'),
      REPORTS_CLICKHOUSE_PASSWORD: 'gps_reports_ch_local',
      S3_ENDPOINT: inject('s3Url'),
      S3_CREATE_BUCKET: 'true',
      REPORTS_PORT: '0',
      REPORTS_POLL_MS: '50',
      ...x,
    }),
    () => undefined,
  );
  return reporter;
};
const stop = async (): Promise<void> => {
  await reporter?.close();
  reporter = null;
};
async function ch(sql: string): Promise<void> {
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST',
    body: sql,
    headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(await res.text());
}
const clean = async (): Promise<void> => {
  await owner.query('DELETE FROM alert_actions');
  await owner.query('DELETE FROM alerts');
  await owner.query('DELETE FROM alert_rule_versions');
  await owner.query('DELETE FROM alert_rules');
};

interface Rule {
  id: string;
  version: number;
}
const make = async (x: object = {}): Promise<Rule> => {
  const r = await api.post('/v1/alert-rules', boss, {
    name: 'Хурд', severity: 'warning', match: 'all', conditions: [{ type: 'speed', over_kmh: 80 }],
    scope: { all: false, unit_ids: [unit.id] }, schedule: null, min_duration_s: 0, cooldown_s: 0, ...x,
  });
  expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
  return r.json() as Rule;
};
const url = (r: Rule): string => `/v1/alert-rules/${r.id}/recompute`;
const order = (r: Rule, days = 31, who = boss) => api.post(url(r), who, { version: r.version, days });
const last = async (r: Rule): Promise<RecomputeView | null> => ((await api.get(url(r), boss)).json() as { data: RecomputeView | null }).data;
const finished = (r: Rule): Promise<RecomputeView> =>
  vi.waitFor(async () => {
    const x = await last(r);
    if (!x || x.status === 'queued' || x.status === 'running') throw new Error(x?.status ?? 'алга');
    return x;
  }, { timeout: 20_000, interval: 100 });
interface AlertItem {
  id: string;
  started_at: string;
  ended_at: string | null;
  recomputed: boolean;
  message: string | null;
}
const alerts = async (r: Rule): Promise<AlertItem[]> =>
  ((await api.get(`/v1/alerts?rule_id=${r.id}`, boss)).json() as { data: AlertItem[] }).data.reverse();

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
  unit = t.units.filter((u) => u.status === 'active').at(-1) as SeedUnit;
  // 90 км/ц 0–60 с, 120 км/ц 600–660 с.
  const speeds: [number, number][] = [[0, 90], [30, 95], [60, 20], [600, 118], [630, 120], [660, 10]];
  const rows = speeds.map(([s, v]) => {
    const time = at(s).replace('T', ' ').replace('Z', '');
    return `('${t.tenant.id}', '${unit.id}', '${time}', '${time}', 'ok', 'teltonika', '019d0000-0000-7000-8000-${String(s).padStart(12, '0')}', 0, true, 47.9, 106.9, ${String(v)}, 0, true, true, 'OK')`;
  });
  await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id,
      record_index, has_position, latitude, longitude, speed_kmh, course_deg, valid, ignition, quality) VALUES ${rows.join(',')}`);
}, 300_000);
beforeEach(clean);
afterAll(async () => {
  await stop();
  await clean();
  await api.close();
  await owner.end();
});

describe('/v1/alert-rules/{id}/recompute', () => {
  it('эрх, хувилбар, хязгаар, нэг дор нэг, цуцлах', async () => {
    const r = await make();
    expect(await last(r)).toBeNull();
    expect((await order(r, 7, viewer)).statusCode).toBe(403);
    expect((await api.get(url(r), viewer)).statusCode).toBe(403);
    expect((await order(r, 32)).statusCode).toBe(400);
    expect((await order({ ...r, version: 9 }, 7)).statusCode).toBe(409);
    expect((await api.delete(url(r), boss)).statusCode).toBe(404);
    const first = await order(r, 7);
    expect(first.statusCode).toBe(202);
    expect(first.json()).toMatchObject({ status: 'queued', rule_version: 1, units_done: 0, error: null });
    const second = await make({ name: 'Өөр' });
    expect((await order(second, 7)).statusCode).toBe(409);
    expect((await api.delete(url(r), boss)).statusCode).toBe(204);
    expect((await last(r))?.status).toBe('cancelled');
    expect((await order(second, 7)).statusCode).toBe(202);
    await api.patch(`/v1/alert-rules/${second.id}`, boss, { version: 1, enabled: false });
    expect((await order({ ...second, version: 2 }, 7)).statusCode).toBe(409);
  });

  it('үүсгэх, дүрэм засаад дахин: хасагдсан нь нээгдэнэ ч жагсаалтад байхгүй; хариу өгсөн нь үлдэнэ', async () => {
    const p = await start();
    try {
      const r = await make({ message: '{speed} км/ц' });
      await order(r);
      expect(await finished(r)).toMatchObject({ status: 'done', units_total: 1, units_done: 1, added: 2, removed: 0, changed: 0, kept: 0 });
      const [slow, fast] = await alerts(r);
      expect(slow).toMatchObject({ started_at: at(0), ended_at: at(60), recomputed: true, message: '95 км/ц' });
      expect(fast).toMatchObject({ started_at: at(600), ended_at: at(660) });
      const sent = await owner.query('SELECT 1 FROM alert_deliveries WHERE alert_id = ANY($1::uuid[])', [[slow?.id, fast?.id]]);
      expect(sent.rows).toEqual([]);
      // Ижил дүрмээр дахин: өөрчлөлтгүй.
      await order(r);
      expect(await finished(r)).toMatchObject({ added: 0, removed: 0, changed: 0, kept: 2 });

      const edited = (await api.patch(`/v1/alert-rules/${r.id}`, boss, { version: 1, conditions: [{ type: 'speed', over_kmh: 100 }] })).json() as Rule;
      await order(edited);
      expect(await finished(edited)).toMatchObject({ added: 0, removed: 1, kept: 1 });
      expect((await alerts(r)).map((x) => x.id)).toEqual([fast?.id]);
      const gone = await api.get(`/v1/alerts/${slow?.id ?? ''}`, boss);
      expect(gone.statusCode).toBe(200);
      expect(gone.json()).toMatchObject({ can_act: false, superseded_at: expect.any(String) as string });
      expect((await api.post(`/v1/alerts/${slow?.id ?? ''}/comments`, boss, { comment: 'х' })).statusCode).toBe(404);
      expect((await api.post('/v1/alerts/acknowledge', boss, { ids: [slow?.id] })).json()).toEqual({ acknowledged_ids: [] });

      await api.post('/v1/alerts/acknowledge', boss, { ids: [fast?.id] });
      const higher = (await api.patch(`/v1/alert-rules/${r.id}`, boss, { version: 2, conditions: [{ type: 'speed', over_kmh: 150 }] })).json() as Rule;
      await order(higher);
      expect(await finished(higher)).toMatchObject({ removed: 0, kept: 1 });
      const metrics = await (await fetch(`http://127.0.0.1:${String(p.port)}/metrics`)).text();
      expect(metrics).toContain('reports_alert_recomputes_total{result="done"} 4');
      expect(metrics).toContain('reports_alert_recomputes_pending 0');
    } finally {
      await stop();
    }
  });

  it('түүхийн сан унасан бол юу ч өөрчлөхгүй, дахин оролдоно', async () => {
    const r = await make();
    await start({ CLICKHOUSE_URL: 'http://127.0.0.1:1' });
    try {
      await order(r);
      await vi.waitFor(async () => {
        expect(await last(r)).toMatchObject({ status: 'queued', error: 'unavailable', added: 0 });
      }, { timeout: 15_000, interval: 100 });
    } finally {
      await stop();
    }
  });
});
