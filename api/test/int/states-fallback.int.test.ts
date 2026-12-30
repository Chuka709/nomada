// GET /v1/states Valkey унтарсан үед (docs/12): ClickHouse-оос сүүлийн төлөв, tenant + ACL хэвээр; хоёулаа унтарвал 503.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type SeedUnit, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
// Сонсдоггүй порт — холболт тэр дороо татгалзана.
const DEAD_VALKEY = 'redis://127.0.0.1:1';
const DEAD_CH = 'http://127.0.0.1:1';

let owner: Pool;
let fallback: TestApp;
let bothDown: TestApp;

const two = (t: TenantSeed): [SeedUnit, SeedUnit] => {
  const [x, y] = t.units;
  if (!x || !y) throw new Error('seed-д машин дутуу');
  return [x, y];
};

const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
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

interface Page {
  data: { unit_id: string; device_time: string | null; position: { lat: number; speed_kmh: number | null } | null; connection: { status: string } }[];
  next_cursor: string | null;
}

const ago = (ms: number): string => new Date(Date.now() - ms).toISOString().replace('T', ' ').replace('Z', '');

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  const [a, b] = two(small);
  const [m, lost] = two(medium);
  // a: хоёр OK цэг (сүүлийнх нь ялна) + сүүлд нь JUMP (байршилд орохгүй, гэхдээ «сүүлийн мессеж»).
  // b: 40 хоногийн өмнө (lookback-аас гадуур). m: өөр tenant — small-ийн хэрэглэгчид хэзээ ч харагдахгүй.
  // m-ийн мөрийг small-ийн tenant_id-гүйгээр, гэхдээ small-ийн unit a-тай ижил unit_id-аар ч бичнэ.
  await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, has_position, latitude, longitude, speed_kmh, valid, quality) VALUES
    ('${small.tenant.id}', '${a.id}', '${ago(120_000)}', '${ago(119_000)}', true, 47.1, 106.1, 10, true, 'OK'),
    ('${small.tenant.id}', '${a.id}', '${ago(60_000)}', '${ago(59_000)}', true, 47.2, 106.2, 50, true, 'OK'),
    ('${small.tenant.id}', '${a.id}', '${ago(30_000)}', '${ago(29_000)}', true, 10.0, 10.0, 900, true, 'JUMP'),
    ('${small.tenant.id}', '${b.id}', '${ago(40 * 86_400_000)}', '${ago(40 * 86_400_000)}', true, 46.0, 105.0, 0, true, 'OK'),
    ('${medium.tenant.id}', '${m.id}', '${ago(60_000)}', '${ago(59_000)}', true, 49.0, 107.0, 20, true, 'OK'),
    ('${medium.tenant.id}', '${lost.id}', '${ago(1_800_000)}', '${ago(1_799_000)}', true, 0, 0, 0, false, 'OUT_OF_RANGE'),
    ('${medium.tenant.id}', '${lost.id}', '${ago(1_200_000)}', '${ago(1_199_000)}', true, 48.5, 107.0, 40, true, 'OK'),
    ('${medium.tenant.id}', '${lost.id}', '${ago(600_000)}', '${ago(599_000)}', true, 48.6, 107.0, 40, false, 'NO_FIX'),
    ('${medium.tenant.id}', '${lost.id}', '${ago(60_000)}', '${ago(59_000)}', true, 0, 0, 0, false, 'OUT_OF_RANGE'),
    ('${medium.tenant.id}', '${a.id}', '${ago(10_000)}', '${ago(9_000)}', true, 1.0, 1.0, 1, true, 'OK')`);
  fallback = await startApp({ VALKEY_URL: DEAD_VALKEY });
  bothDown = await startApp({ VALKEY_URL: DEAD_VALKEY, CLICKHOUSE_URL: DEAD_CH });
}, 120_000);

afterAll(async () => {
  await fallback.close();
  await bothDown.close();
  await owner.end();
});

describe('GET /v1/states — Valkey унтарсан', () => {
  it('ClickHouse-оос: сүүлийн OK байршил, сүүлийн мессеж; header X-State-Source', async () => {
    const [a, b] = two(small);
    const res = await fallback.get('/v1/states?limit=1000', user(small, 'owner'));
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-state-source']).toBe('clickhouse');
    const page = res.json() as Page;
    expect(page.data).toHaveLength(small.units.length);
    const sa = page.data.find((s) => s.unit_id === a.id);
    expect(sa?.position).toMatchObject({ lat: 47.2, speed_kmh: 50 });
    expect(sa?.connection.status).toBe('online');
    // b: lookback-аас хуучин → мэдээгүй
    const sb = page.data.find((s) => s.unit_id === b.id);
    expect(sb?.position).toBeNull();
    expect(sb?.connection.status).toBe('never_connected');
  });

  it('GPS дохио алдсан: сүүлийн байршлаас хойших эхний дохиогүй бичлэгээс', async () => {
    const [m, lost] = two(medium);
    const page = (await fallback.get('/v1/states?limit=1000', user(medium, 'owner'))).json() as {
      data: { unit_id: string; gps_lost: boolean; no_fix_since: string | null; moving: boolean; position: { lat: number } | null }[];
    };
    const s = page.data.find((x) => x.unit_id === lost.id);
    expect(s).toMatchObject({ gps_lost: true, moving: false, position: { lat: 48.5 } });
    const minutes = (Date.now() - Date.parse(s?.no_fix_since ?? '')) / 60_000;
    expect(minutes).toBeGreaterThan(9.5);
    expect(minutes).toBeLessThan(15);
    expect(page.data.find((x) => x.unit_id === m.id)).toMatchObject({ gps_lost: false, no_fix_since: null });
  });

  it('өөр tenant-ийн мөр орохгүй (ижил unit_id ч)', async () => {
    const res = await fallback.get('/v1/states?limit=1000', user(small, 'owner'));
    const lats = (res.json() as Page).data.map((s) => s.position?.lat).filter((x) => x !== undefined);
    expect(lats).not.toContain(1.0);
    expect(lats).not.toContain(49.0);
  });

  it('ACL: viewer зөвхөн өөрийн бүлгийн машинууд', async () => {
    const owners = (await fallback.get('/v1/states?limit=1000', user(small, 'owner'))).json() as Page;
    const viewers = (await fallback.get('/v1/states?limit=1000', user(small, 'viewer'))).json() as Page;
    expect(viewers.data.length).toBeGreaterThan(0);
    expect(viewers.data.length).toBeLessThan(owners.data.length);
  });

  it('Valkey ба ClickHouse хоёулаа унтарсан → 503', async () => {
    const res = await bothDown.get('/v1/states?limit=10', user(small, 'owner'));
    expect(res.statusCode).toBe(503);
  });
});
