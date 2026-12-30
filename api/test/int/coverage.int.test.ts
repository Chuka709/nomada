// GET /v1/network/coverage ба мессежийн сүлжээний талбар (ADR-0036).
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type SeedUnit, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import type { Coverage } from '../../src/history/coverage.controller';
import { MAX_UNIT_IDS, unitList, unitParams } from '../../src/history/network';
import type { UnitMessage } from '../../src/history/messages.controller';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const active = (t: TenantSeed): SeedUnit[] => t.units.filter((u) => u.status === 'active');
const [skewed, plain, typed] = active(small) as [SeedUnit, SeedUnit, SeedUnit, ...SeedUnit[]];
const [foreign] = active(medium) as [SeedUnit, ...SeedUnit[]];

// Бусад тестийн файлаас тусдаа цонх.
const BASE = Math.floor((Date.now() - 60 * 86_400_000) / 60_000) * 60_000;
const ts = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
const window = `from=${encodeURIComponent(new Date(BASE).toISOString())}&to=${encodeURIComponent(new Date(BASE + 86_400_000).toISOString())}`;

async function ch(sql: string): Promise<void> {
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST', body: sql, headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' }, signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(await res.text());
}

let owner: Pool;
let app: TestApp;
let n = 0;
interface P { delayS: number; lat?: number; lon?: number; int?: string; str?: string; protocol?: string; valid?: boolean }
const row = (t: TenantSeed, u: SeedUnit, minute: number, p: P): string => {
  const at = BASE + minute * 60_000;
  n += 1;
  return `('${t.tenant.id}', '${u.id}', '${ts(at)}', '${ts(at + p.delayS * 1000)}', 'OK', '${p.protocol ?? 'teltonika'}', '019b0000-0000-7000-8000-${String(n).padStart(12, '0')}',
    0, ${String(n)}, true, ${String(p.lat ?? 47.9)}, ${String(p.lon ?? 106.9)}, 10, 90, ${String(p.valid ?? true)}, 'OK', {}, {${p.int ?? ''}}, {${p.str ?? ''}})`;
};
const tower = (mcc: number, mnc: number, type: string): string =>
  `'network': '{"radioType":"${type}","cellTowers":[{"mobileCountryCode":${String(mcc)},"mobileNetworkCode":${String(mnc)}}]}'`;

const coverage = async (qs = '', t = small, login = 'owner'): Promise<Coverage> => {
  const res = await app.get(`/v1/network/coverage?${window}${qs}`, user(t, login));
  expect(res.statusCode).toBe(200);
  return res.json() as Coverage;
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await owner.query(`UPDATE devices SET model_id = 'teltonika-fmb920', protocol = 'teltonika', installed_at = $2 WHERE unit_id = $1 AND removed_at IS NULL`, [skewed.id, new Date(BASE - 86_400_000)]);
  await owner.query(`UPDATE devices SET model_id = 'teltonika-fmc130', protocol = 'teltonika', installed_at = $2 WHERE unit_id = $1 AND removed_at IS NULL`, [typed.id, new Date(BASE - 86_400_000)]);
  const ok = "'operator': 42888, 'rssi': 4";
  await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id, record_index, dedupe_hash,
      has_position, latitude, longitude, speed_kmh, course_deg, valid, quality, params_float, params_int, params_str) VALUES ${[
    // Цаг нь 5 минут зөрсөн төхөөрөмж: зөрүү нь хоцролт биш.
    ...Array.from({ length: 20 }, (_, i) => row(small, skewed, i, { delayS: 300, int: ok })),
    row(small, skewed, 20, { delayS: 420, int: "'operator': 0, 'rssi': 0", lat: 47.2, lon: 105.5 }),
    row(small, skewed, 21, { delayS: 1800, int: ok, lat: 47.2, lon: 105.5 }),
    row(small, skewed, 22, { delayS: 300, int: ok, valid: false }),
    // Дохио, операторын хуваарь нь танигдахгүй протокол; «gsm» нь Traccar-ийн анхдагч утга.
    row(small, plain, 0, { delayS: 1, protocol: 'gt06', int: "'rssi': 3, 'operator': 0", str: tower(428, 99, 'gsm') }),
    row(small, plain, 1, { delayS: 1, protocol: 'gt06', int: "'archive': 1", str: tower(428, 99, 'lte') }),
    row(small, plain, 2, { delayS: 1, protocol: 'gt06', str: tower(0, 0, 'gsm') }),
    row(small, typed, 0, { delayS: 1, int: "'operator': 42899, 'rssi': 25, 'io237': 2" }),
    row(small, typed, 1, { delayS: 1, int: "'operator': 7, 'io237': 99" }),
    row(medium, foreign, 0, { delayS: 1, int: "'operator': 42891, 'rssi': 5" }),
  ].join(',')}`);
  app = await startApp();
}, 180_000);
afterAll(async () => {
  await app.close();
  await ch('TRUNCATE TABLE positions');
  await owner.end();
});

describe('GET /v1/network/coverage', () => {
  it('цагийн зөрүү хасагдаж, сүлжээгүй ба нөхөж ирсэн нь тусдаа тоологдоно', async () => {
    const c = await coverage(`&unit_id=${skewed.id}`);
    expect(c.summary).toEqual({ points: 22, units: 1, reported: 22, no_network: 1, late: 2, signal_percent: 76 });
    expect(c.operators).toEqual([
      { operator: { code: '42888', name: 'Unitel' }, generation: '2g', points: 21, no_network: 0, late: 1, signal_percent: 80 },
    ]);
    expect(c.cells.map((x) => [x.points, x.no_network, x.late, x.signal_percent])).toEqual([[20, 0, 0, 80], [2, 1, 2, 40]]);
  });

  it('нүд нь цэгээ тойрсон зургаан өнцөгт, [lon, lat]; detail нэмэхэд жижгэрнэ', async () => {
    const size = async (detail: number): Promise<number> => {
      const [cell] = (await coverage(`&unit_id=${skewed.id}&detail=${String(detail)}`)).cells;
      const lon = cell?.ring.map((p) => p[0]) ?? [];
      const lat = cell?.ring.map((p) => p[1]) ?? [];
      expect(lon).toHaveLength(6);
      expect(Math.min(...lon)).toBeLessThan(106.9);
      expect(Math.max(...lon)).toBeGreaterThan(106.9);
      expect(Math.min(...lat)).toBeLessThan(47.9);
      expect(Math.max(...lat)).toBeGreaterThan(47.9);
      return Math.max(...lat) - Math.min(...lat);
    };
    expect(await size(5)).toBeGreaterThan(4 * (await size(7)));
  });

  it('мэдэхгүйг таахгүй: протоколын 0, танигдаагүй код, хуваарьгүй дохио, анхдагч «gsm»', async () => {
    const p = await coverage(`&unit_id=${plain.id}`);
    expect(p.summary).toEqual({ points: 3, units: 1, reported: 2, no_network: 0, late: 1, signal_percent: null });
    expect(p.operators.map((o) => [o.operator?.name ?? null, o.generation, o.points])).toEqual(
      expect.arrayContaining([['Mobicom', null, 1], ['Mobicom', '4g', 1], [null, null, 1]]),
    );
    const t = await coverage(`&unit_id=${typed.id}`);
    expect(t.summary).toMatchObject({ reported: 1, signal_percent: null });
    expect(t.operators.map((o) => [o.operator?.code ?? null, o.generation])).toEqual(expect.arrayContaining([['42899', '4g'], [null, null]]));
  });

  it('бүх машин: зөвхөн өөрийн байгууллага; өөр байгууллагын машин 404', async () => {
    const all = await coverage();
    expect(all.summary).toMatchObject({ points: 27, units: 3 });
    expect(all.operators.some((o) => o.operator?.name === 'Skytel')).toBe(false);
    expect((await app.get(`/v1/network/coverage?${window}&unit_id=${foreign.id}`, user(small, 'owner'))).statusCode).toBe(404);
  });

  it('хоосон хугацаа, буруу параметр, сан унтарсан', async () => {
    const later = `from=${encodeURIComponent(new Date(BASE - 9 * 86_400_000).toISOString())}&to=${encodeURIComponent(new Date(BASE - 8 * 86_400_000).toISOString())}`;
    const none = await app.get(`/v1/network/coverage?${later}`, user(small, 'owner'));
    expect(none.json()).toMatchObject({ summary: { points: 0 }, cells: [], operators: [] });
    for (const bad of ['&detail=12', '&detail=x', '&unit_id=x']) {
      expect((await app.get(`/v1/network/coverage?${window}${bad}`, user(small, 'owner'))).statusCode, bad).toBe(400);
    }
    const wide = `from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z`;
    expect((await app.get(`/v1/network/coverage?${wide}`, user(small, 'owner'))).statusCode).toBe(400);
    const down = await startApp({ CLICKHOUSE_URL: 'http://127.0.0.1:1' });
    expect((await down.get(`/v1/network/coverage?${window}`, user(small, 'owner'))).statusCode).toBe(503);
    await down.close();
  });
});

it('мессеж бүр сүлжээ, нөхөж ирсэн эсэхээ хэлнэ', async () => {
  const res = await app.get(`/v1/units/${skewed.id}/messages?${window}&order=desc&limit=4`, user(small, 'owner'));
  const { data } = res.json() as { data: UnitMessage[] };
  const unitel = { registered: true, operator: { code: '42888', name: 'Unitel' }, generation: '2g', signal_percent: 80 };
  expect(data.map((m) => [m.late, m.network])).toEqual([
    [false, unitel],
    [true, unitel],
    [true, { registered: false, operator: null, generation: null, signal_percent: 0 }],
    [false, unitel],
  ]);
});

it('олон мянган машины жагсаалт ClickHouse-ийн параметрийн хэмжээнд багтана', async () => {
  const ids = Array.from({ length: MAX_UNIT_IDS }, () => crypto.randomUUID());
  const url = new URL(inject('clickhouseUrl'));
  for (const name of ['units', 'units_2g', 'units_type']) {
    for (const [k, v] of Object.entries(unitParams(name, ids))) url.searchParams.set(`param_${k}`, v);
  }
  const res = await fetch(url, {
    method: 'POST', body: `SELECT length(${unitList('units')}), length(${unitList('units_type')})`,
    headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' }, signal: AbortSignal.timeout(10_000),
  });
  expect(await res.text()).toBe(`${String(MAX_UNIT_IDS)}\t${String(MAX_UNIT_IDS)}\n`);
  expect(() => unitParams('units', [...ids, ids[0] ?? ''])).toThrow(RangeError);
});
