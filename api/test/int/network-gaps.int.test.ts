// GET /v1/network/gaps (ADR-0051): сүлжээ тасардаг газар, хугацаа, ACL.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type SeedUnit, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import type { NetworkGap } from '../../src/state/network-gaps.controller';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const active = (t: TenantSeed): SeedUnit[] => t.units.filter((u) => u.status === 'active');
const [a, b, c] = active(small) as [SeedUnit, SeedUnit, SeedUnit, ...SeedUnit[]];
const [foreign] = active(medium) as [SeedUnit, ...SeedUnit[]];
const MIN = 60_000;
const DAY = 86_400_000;
const NOW = Date.now();
const ts = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');

async function ch(sql: string): Promise<void> {
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST', body: sql, headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' }, signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(await res.text());
}
let owner: Pool;
let app: TestApp;
let n = 0;
/** `op` 0 — сүлжээгүй, null — төхөөрөмж хэлдэггүй. */
const row = (t: TenantSeed, u: SeedUnit, at: number, lat: number, op: number | null, late = 0): string => {
  n += 1;
  return `('${t.tenant.id}', '${u.id}', '${ts(at)}', '${ts(at + late)}', 'OK', 'teltonika', '019b0000-0000-7000-8000-${String(n).padStart(12, '0')}',
    0, ${String(n)}, true, ${String(lat)}, 105, 60, 0, true, 'OK', {}, {${op === null ? '' : `'operator': ${String(op)}`}}, {})`;
};
/** Хойшоо явж 47.00-д сүлжээ нь тасраад `gap` минутын дараа 47.50-д сэргэнэ. */
const trip = (t: TenantSeed, u: SeedUnit, at: number, gap: number): string[] => [
  row(t, u, at, 46.99, 42888), row(t, u, at + MIN, 47, 0), row(t, u, at + 2 * MIN, 47.01, 0), row(t, u, at + (gap / 2) * MIN, 47.2, 0),
  row(t, u, at + (gap + 1) * MIN, 47.5, 42888),
];
const gaps = async (ids: string[], t = small, login = 'owner'): Promise<NetworkGap[]> => {
  const res = await app.get(`/v1/network/gaps?unit_ids=${ids.join(',')}`, user(t, login));
  expect(res.statusCode).toBe(200);
  return (res.json() as { data: NetworkGap[] }).data;
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  // Өмнөх тестийн файлаас үлдсэн цэг машиныг «холбоотой» болгоно.
  await ch('TRUNCATE TABLE positions');
  await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id, record_index, dedupe_hash,
      has_position, latitude, longitude, speed_kmh, course_deg, valid, quality, params_float, params_int, params_str) VALUES ${[
    // b нь гурван удаа 30, 40, 50 минут тасарсан; нэг удаа тасралгүй явсан.
    ...[30, 40, 50].flatMap((gap, i) => trip(small, b, NOW - (10 + i) * DAY, gap)),
    row(small, b, NOW - 20 * DAY, 47, 42888),
    // Захад анивчсан: хоёр хэсэг нь нэг тасралт.
    row(small, b, NOW - 9 * DAY, 46.99, 42888), row(small, b, NOW - 9 * DAY + MIN, 47, 0), row(small, b, NOW - 9 * DAY + 3 * MIN, 47, 42888),
    row(small, b, NOW - 9 * DAY + 4 * MIN, 47, 0), row(small, b, NOW - 9 * DAY + 41 * MIN, 47.4, 42888),
    // a: одоо тэнд чимээгүй болсон, 40 минут.
    row(small, a, NOW - 41 * MIN, 46.97, 42888), row(small, a, NOW - 40 * MIN, 46.99, 42888),
    // c: сүлжээтэй, гэхдээ хожимдож ирдэг газар (сервер зогссон): нотолгоо биш.
    ...[1, 2, 3, 4].map((d) => row(small, b, NOW - d * DAY, 49, 42888, 5 * 3_600_000)),
    row(small, c, NOW - 30 * MIN, 49, 42888),
    // Өөр байгууллага: ижил газарт 5 цаг.
    ...trip(medium, foreign, NOW - 5 * DAY, 300), ...trip(medium, foreign, NOW - 7 * DAY, 300),
    row(medium, foreign, NOW - 20 * MIN, 46.99, 42888),
  ].join(',')}`);
  // Valkey-гүй: сүүлийн төлөв нь мөн ClickHouse-оос.
  app = await startApp({ VALKEY_URL: 'redis://127.0.0.1:1' });
}, 180_000);
afterAll(async () => {
  await app.close();
  await ch('TRUNCATE TABLE positions');
  await owner.end();
});

describe('GET /v1/network/gaps', () => {
  it('ихэвчлэн тасардаг газар: хугацаа нь өөрийн байгууллагын түүхээр', async () => {
    const [g, ...rest] = await gaps([a.id]);
    expect(rest).toEqual([]);
    expect(g).toMatchObject({ unit_id: a.id, kind: 'usual', losses: 4, passes: 5, typical_s: 40 * 60, longest_s: 50 * 60, overdue: false });
  });
  it('хоцорч ирсэн нь сүлжээгүйн нотолгоо биш; ердийн бус газар', async () => {
    expect(await gaps([c.id])).toMatchObject([{ kind: 'unusual', losses: 0, passes: 4, typical_s: null }]);
  });
  it('олон машин, харах эрхгүй нь орохгүй', async () => {
    expect((await gaps([a.id, c.id, foreign.id])).map((g) => g.unit_id).sort()).toEqual([a.id, c.id].sort());
    expect(await gaps([a.id], medium)).toEqual([]);
    expect(await gaps([foreign.id], medium)).toMatchObject([{ kind: 'usual', losses: 2, passes: 2, longest_s: 300 * 60 }]);
  });
  it('буруу хүсэлт', async () => {
    const o = user(small, 'owner');
    for (const q of ['', '?unit_ids=', '?unit_ids=x', `?unit_ids=${Array.from({ length: 11 }, (_, i) => `019b0000-0000-7000-8000-${String(i).padStart(12, '0')}`).join(',')}`]) {
      expect((await app.get(`/v1/network/gaps${q}`, o)).statusCode, q).toBe(400);
    }
  });
});
