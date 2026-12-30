// Түүхийн сангийн хязгаар (docs/15, docs/05 API4): нэг байгууллага квотоо дуусгахад бусад нь уншсаар байна; API бичих эрхгүй.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [one, two] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const NOW = Date.now();
const ts = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
const unitOf = (t: TenantSeed): string => t.units.find((u) => u.status === 'active')?.id ?? '';
const boss = (t: TenantSeed) => {
  const u = t.users.find((x) => x.email.startsWith('owner@'));
  if (!u) throw new Error('owner');
  return u;
};
const track = (t: TenantSeed): string =>
  `/v1/units/${unitOf(t)}/track?from=${encodeURIComponent(new Date(NOW - 3600_000).toISOString())}&to=${encodeURIComponent(new Date(NOW + 60_000).toISOString())}`;

async function ch(sql: string, user = 'gps', password = 'gps_ch_test', settings = ''): Promise<{ ok: boolean; text: string }> {
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps${settings}`, {
    method: 'POST', body: sql, headers: { 'X-ClickHouse-User': user, 'X-ClickHouse-Key': password }, signal: AbortSignal.timeout(30_000),
  });
  return { ok: res.ok, text: await res.text() };
}
const asApi = (sql: string, settings = '') => ch(sql, 'gps_api', 'gps_api_ch_local', settings);

let owner: Pool;
const apps: TestApp[] = [];
const start = async (env: Record<string, string>): Promise<TestApp> => {
  const app = await startApp(env);
  apps.push(app);
  return app;
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  const rows = [one, two].flatMap((t, k) =>
    [0, 1, 2].map((i) => `('${t.tenant.id}', '${unitOf(t)}', '${ts(NOW - i * 60_000)}', '${ts(NOW)}', 'ok', 'gt06', '019b0000-0000-7000-8000-00000000aa${String(k)}${String(i)}', 0, ${String(900 + k * 10 + i)}, true, 47.9, 106.9, 9, 10, 0, true, 'OK')`));
  const res = await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id, record_index,
    dedupe_hash, has_position, latitude, longitude, satellites, speed_kmh, course_deg, valid, quality) VALUES ${rows.join(',')}`);
  if (!res.ok) throw new Error(res.text);
}, 180_000);
afterAll(async () => {
  for (const app of apps) await app.close();
  await ch('TRUNCATE TABLE positions');
  await owner.end();
});

describe('түүхийн хязгаар', () => {
  it('квотоо дуусгасан байгууллага 429 + Retry-After авна, нөгөө нь хэвийн', async () => {
    const app = await start({ CLICKHOUSE_USER: 'test_quota', CLICKHOUSE_PASSWORD: 'test_quota' });
    for (let i = 0; i < 2; i++) expect((await app.get(track(one), boss(one))).statusCode).toBe(200);
    const over = await app.get(track(one), boss(one));
    expect(over.statusCode).toBe(429);
    expect(over.json()).toMatchObject({ code: 'history_quota' });
    expect(over.headers['retry-after']).toBe('600');
    expect((await app.get(track(two), boss(two))).statusCode).toBe(200);
    // Тоолуур сервер талд: API-ийн өөр процессоос ч мөн хаалттай.
    const second = await start({ CLICKHOUSE_USER: 'test_quota', CLICKHOUSE_PASSWORD: 'test_quota' });
    expect((await second.get(track(one), boss(one))).statusCode).toBe(429);
    // Сүүлийн төлөв, самбар квотоос болж 500 өгөхгүй.
    expect([200, 503]).toContain((await app.get(`/v1/units/${unitOf(one)}/state`, boss(one))).statusCode);
  });

  it('нэг асуулга хэт олон мөр уншвал 422, хугацаагаа богиносгохыг хэлнэ', async () => {
    const app = await start({ CLICKHOUSE_USER: 'test_size', CLICKHOUSE_PASSWORD: 'test_size' });
    const res = await app.get(track(one), boss(one));
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: 'history_too_large' });
  });

  it('API-ийн хэрэглэгч зөвхөн уншина, хязгаараа өсгөж чадахгүй', async () => {
    expect((await asApi('SELECT count() FROM positions')).ok).toBe(true);
    for (const sql of ['TRUNCATE TABLE positions', 'ALTER TABLE positions DELETE WHERE 1', 'DROP TABLE raw_packets', 'INSERT INTO positions (tenant_id) VALUES (generateUUIDv4())', 'CREATE TABLE x (a Int8) ENGINE = Memory']) {
      expect((await asApi(sql)).text, sql).toContain('ACCESS_DENIED');
    }
    for (const s of ['max_rows_to_read=0', 'max_rows_to_read=900000000', 'max_memory_usage=9000000000', 'max_execution_time=600', 'max_execution_time=0']) {
      expect((await asApi('SELECT 1', `&${s}`)).text, s).toContain('SETTING_CONSTRAINT_VIOLATION');
    }
  });

  it('уншсан мөр байгууллага бүрийн түлхүүрээр тоологдоно', async () => {
    const app = await start({});
    expect((await app.get(track(two), boss(two))).statusCode).toBe(200);
    const { text } = await ch(`SELECT quota_key, max(read_rows) > 0 AS used, count() AS windows FROM system.quotas_usage
      WHERE quota_name = 'gps_api' AND quota_key = '${two.tenant.id}' GROUP BY quota_key FORMAT CSV`);
    expect(text.trim()).toBe(`"${two.tenant.id}",1,2`);
  });
});
