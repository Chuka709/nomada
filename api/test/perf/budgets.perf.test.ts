// docs/15 «Хурдны төсөв»-ийн API-ийн хэсэг: 20,000 машинтай нэг байгууллага, 5 сая цэгийн дунд. Шөнө бүр (perf-nightly.yml);
// PR-д ажиллуулахгүй: ачаалалтай runner дээр санамсаргүй унана. Дүнг хүснэгтээр хэвлэнэ.
import { appendFileSync } from 'node:fs';
import Redis from 'iovalkey';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { startApp, type TestApp, type TestUser } from '../int/helpers/app';

const T = 'e7000000-0000-7000-8000-0000000f0001';
const UNITS = 20_000;
const boss: TestUser = { tenantId: T, idpSubject: 'perf-boss' };
const unitId = (n: number): string => `e7000000-0000-7000-8000-${(0x10000000 + n).toString(16).padStart(12, '0')}`;
const DAY = 86_400_000;
const END = Math.floor(Date.now() / DAY) * DAY;
const iso = (ms: number): string => encodeURIComponent(new Date(ms).toISOString());

let owner: Pool;
let valkey: Redis;
let app: TestApp;
const results: string[] = [];

async function ch(sql: string): Promise<string> {
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST', body: sql, headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' }, signal: AbortSignal.timeout(120_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(text);
  return text;
}

/** Олноор оруулсны дараах арын нэгтгэл дуустал: эс бөгөөс тестийн бэлтгэлийг хэмжинэ. */
async function settled(): Promise<void> {
  const until = Date.now() + 120_000;
  for (let quiet = 0; quiet < 3; ) {
    if (Date.now() > until) throw new Error('ClickHouse-ийн нэгтгэл 2 минутад дуусаагүй');
    quiet = Number(await ch(`SELECT count() FROM system.merges WHERE table = 'positions'`)) === 0 ? quiet + 1 : 0;
    await new Promise((done) => setTimeout(done, 1_000));
  }
}

/** Халаасны дараа `runs` удаа; p95 нь төсөвт багтах ёстой. `limitMs = null` бол зөвхөн хүснэгтэд бичнэ. */
async function budget(name: string, limitMs: number | null, runs: number, once: (i: number) => Promise<void>): Promise<void> {
  for (let i = 0; i < 5; i++) await once(i);
  const ms: number[] = [];
  for (let i = 0; i < runs; i++) {
    const from = performance.now();
    await once(i);
    ms.push(performance.now() - from);
  }
  ms.sort((a, b) => a - b);
  const at = (q: number): number => ms[Math.min(ms.length - 1, Math.ceil(q * ms.length) - 1)] ?? NaN;
  results.push(`| ${name} | ${at(0.5).toFixed(0)} | ${at(0.95).toFixed(0)} | ${limitMs === null ? 'зөвхөн хэмжинэ' : String(limitMs)} |`);
  if (limitMs !== null) expect(at(0.95), `${name}: p95, мс`).toBeLessThanOrEqual(limitMs);
}

async function ok(url: string): Promise<{ data: unknown[]; next_cursor?: string | null }> {
  const res = await app.get(url, boss);
  expect(res.statusCode, url).toBe(200);
  return res.json() as { data: unknown[]; next_cursor?: string | null };
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 'perf' });
  await owner.query(`INSERT INTO tenants (id, name, unit_limit) VALUES ($1, 'Хурдны тест', 50000)`, [T]);
  await owner.query(`INSERT INTO roles (tenant_id, name) VALUES ($1, 'Харагч')`, [T]);
  await owner.query(
    `INSERT INTO role_permissions (tenant_id, role_id, permission) SELECT tenant_id, id, 'positions.view' FROM roles WHERE tenant_id = $1`, [T]);
  await owner.query(
    `INSERT INTO users (tenant_id, idp_subject, email, display_name, role_id, unit_access)
     SELECT $1, 'perf-boss', 'boss@perf.test', 'Х', id, 'all' FROM roles WHERE tenant_id = $1`, [T]);
  await owner.query(
    `INSERT INTO units (id, tenant_id, name)
     SELECT ('e7000000-0000-7000-8000-' || lpad(to_hex(268435456 + n), 12, '0'))::uuid, $1, 'Машин ' || n FROM generate_series(0, $2 - 1) n`, [T, UNITS]);
  await owner.query('ANALYZE');
  valkey = new Redis(inject('valkeyUrl'));
  for (let n = 0; n < UNITS; n += 1000) {
    const batch = valkey.pipeline();
    for (let k = n; k < n + 1000; k++) {
      const seen = new Date(Date.now() - 5_000).toISOString();
      const pos = JSON.stringify({ lat: 47.9, lon: 106.9, speed_kmh: 10, device_time: seen, server_time: seen, protocol: 'teltonika', ignition: true });
      batch.hset(`unit_state:{${T}}:${unitId(k)}`, { pos, device_ms: String(Date.now() - 5_000), seen_ms: String(Date.now()) });
    }
    await batch.exec();
  }
  const cols = `tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id, record_index, dedupe_hash,
    has_position, latitude, longitude, satellites, speed_kmh, course_deg, valid, ignition, quality`;
  const row = (unit: string, at: string): string => `'${T}', ${unit}, ${at}, ${at}, 'ok', 'teltonika', generateUUIDv7(), 0, number, true,
    47.9 + sin(number / 500) / 10, 106.9 + cos(number / 500) / 10, 9, 40 + number % 20, number % 360, true, true, 'OK'`;
  // Бусад машин: 250 цэг тус бүр, сүүлийн хоногт. Хэмжих машин: 10 секунд тутам 30 хоног (≈ 259,200 цэг).
  await ch(`INSERT INTO positions (${cols}) SELECT ${row(`toUUID(concat('e7000000-0000-7000-8000-', lpad(lower(hex(toUInt32(268435457 + number % ${String(UNITS - 1)}))), 12, '0')))`,
    `fromUnixTimestamp64Milli(${String(END - DAY)} + intDiv(number, ${String(UNITS)}) * 345000)`)} FROM numbers(5000000) SETTINGS max_partitions_per_insert_block = 1000`);
  await ch(`INSERT INTO positions (${cols}) SELECT ${row(`'${unitId(0)}'`, `fromUnixTimestamp64Milli(${String(END - 30 * DAY)} + number * 10000)`)} FROM numbers(259200)
    SETTINGS max_partitions_per_insert_block = 1000`);
  // Өдөрт 8 цаг явдаг машин: 10 секунд тутам, 30 хоногт 86,400 цэг.
  await ch(`INSERT INTO positions (${cols}) SELECT ${row(`'${unitId(1)}'`,
    `fromUnixTimestamp64Milli(${String(END - 30 * DAY)} + intDiv(number, 2880) * ${String(DAY)} + (number % 2880) * 10000)`)} FROM numbers(86400)
    SETTINGS max_partitions_per_insert_block = 1000`);
  await settled();
  app = await startApp();
}, 420_000);

afterAll(async () => {
  const table = ['| Асуулга | p50, мс | p95, мс | Төсөв, мс |', '|---|---:|---:|---:|', ...results].join('\n');
  console.log(`\n${table}`);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary) appendFileSync(summary, `### API-ийн хурд (docs/15)\n${table}\n`);
  await app.close();
  valkey.disconnect();
  await owner.end();
});

describe('хурдны төсөв', () => {
  it('сүүлийн төлөв: 20,000 машины дундаас 1,000-ын хуудас', async () => {
    const cursors: (string | null)[] = [null];
    let total = 0;
    for (let i = 0; i < cursors.length; i++) {
      const cursor = cursors[i];
      const page = await ok(`/v1/states?limit=1000${cursor ? `&after=${encodeURIComponent(cursor)}` : ''}`);
      total += page.data.length;
      if (page.next_cursor) cursors.push(page.next_cursor);
    }
    expect(total).toBe(UNITS);
    await budget('Сүүлийн төлөв, 1,000 машины хуудас', 200, 40, async (i) => {
      const cursor = cursors[i % cursors.length];
      await ok(`/v1/states?limit=1000${cursor ? `&after=${encodeURIComponent(cursor)}` : ''}`);
    });
  });

  it('явсан зам: 1 машин, 1 өдөр (8,640 цэг)', async () => {
    await budget('Явсан зам, 1 өдөр', 300, 30, async (i) => {
      const from = END - DAY * (1 + (i % 25));
      expect((await ok(`/v1/units/${unitId(0)}/track?from=${iso(from)}&to=${iso(from + DAY)}&limit=10000&simplify=10`)).data.length).toBeGreaterThan(100);
    });
  });

  it('явсан зам: 1 машин, 30 өдөр, бүх хуудас', async () => {
    const month = (unit: number) => async (): Promise<void> => {
      let after: string | null | undefined = null;
      do {
        const page = await ok(`/v1/units/${unitId(unit)}/track?from=${iso(END - 30 * DAY)}&to=${iso(END)}&limit=10000&simplify=10${after ? `&after=${encodeURIComponent(after)}` : ''}`);
        after = page.next_cursor;
      } while (after);
    };
    await budget('Явсан зам, 30 өдөр, өдөрт 8 цаг (86,400 цэг)', 1_500, 10, month(1));
    // Зогсолгүй 10 секунд тутам илгээдэг машин: 26 хуудас дараалан. Төсвийн ирмэг дээр тул унагахгүй, хэмжинэ (docs/15).
    await budget('Явсан зам, 30 өдөр, 24 цаг (259,200 цэг)', null, 5, month(0));
  }, 120_000);

  it('энгийн жагсаалт, нэг бичлэг', async () => {
    await budget('Машины жагсаалт, 100', 100, 40, async () => {
      expect((await ok('/v1/units?limit=100')).data).toHaveLength(100);
    });
    await budget('Нэг машин', 100, 40, async (i) => {
      expect((await app.get(`/v1/units/${unitId(i)}`, boss)).statusCode).toBe(200);
    });
  });
});
