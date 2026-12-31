// GET /v1/states/at (M01 «Цаг ухраах»): өнгөрсөн нэг агшны төлөв; tenant, ACL хэвээр.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type SeedUnit, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import type { UnitState } from '../../src/state/unit-state';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const [mover, parked, silent, lost, late] = small.units as [SeedUnit, SeedUnit, SeedUnit, SeedUnit, SeedUnit, ...SeedUnit[]];

// Бусад тестийн файлаас тусдаа цонх.
const AT = Math.floor((Date.now() - 100 * 86_400_000) / 60_000) * 60_000;
const MIN = 60_000;
const DAY = 86_400_000;
const ts = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');

async function ch(sql: string): Promise<void> {
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST', body: sql, headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' }, signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(await res.text());
}
const row = (t: TenantSeed, u: SeedUnit, offset: number, lat: number, speed: number, quality = 'OK', serverDelay = 1000): string =>
  `('${t.tenant.id}', '${u.id}', '${ts(AT + offset)}', '${ts(AT + offset + serverDelay)}', true, ${String(lat)}, 106, ${String(speed)}, ${String(quality === 'OK')}, '${quality}')`;

let owner: Pool;
let app: TestApp;
let dead: TestApp;
interface Page { data: UnitState[]; next_cursor: string | null }
const url = (ms: number, qs = '&limit=1000'): string => `/v1/states/at?at=${encodeURIComponent(new Date(ms).toISOString())}${qs}`;
const read = async (ms: number, who = user(small, 'owner'), qs?: string): Promise<Page> => {
  const res = await app.get(url(ms, qs), who);
  expect(res.statusCode).toBe(200);
  return res.json() as Page;
};
const of = (p: Page, u: SeedUnit): UnitState | undefined => p.data.find((s) => s.unit_id === u.id);

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, has_position, latitude, longitude, speed_kmh, valid, quality) VALUES ${[
    row(small, mover, -10 * MIN, 47.1, 30),
    row(small, mover, -MIN, 47.2, 50),
    row(small, mover, -MIN / 2, 10, 900, 'JUMP'),
    // Агшнаас хойшхи бичлэг төлөвт нөлөөлөхгүй.
    row(small, mover, MIN, 47.3, 0),
    row(small, parked, -3 * DAY, 46.5, 0),
    row(small, silent, -8 * DAY, 46, 0),
    row(small, lost, -30 * MIN, 48.5, 40),
    row(small, lost, -20 * MIN, 48.6, 0, 'NO_FIX'),
    row(small, lost, -MIN, 48.6, 0, 'NO_FIX'),
    // Сүлжээгүй үеийн бичлэг таван цагийн дараа ирсэн.
    row(small, late, -2 * MIN, 47.5, 60, 'OK', 5 * 3_600_000),
    row(medium, mover, -MIN, 1, 1),
    row(medium, medium.units[0] as SeedUnit, -MIN, 49, 20),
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

describe('GET /v1/states/at', () => {
  it('агшнаас өмнөх сүүлийн найдвартай байршил, төлөв тэр агшнаар', async () => {
    const p = await read(AT);
    expect(p.data).toHaveLength(small.units.length);
    expect(of(p, mover)).toMatchObject({ position: { lat: 47.2, speed_kmh: 50 }, moving: true, connection: { status: 'online' } });
    expect(of(await read(AT + 2 * MIN), mover)).toMatchObject({ position: { lat: 47.3 }, moving: false, connection: { status: 'online' } });
    expect(of(await read(AT - 5 * MIN), mover)).toMatchObject({ position: { lat: 47.1 } });
  });

  it('удаан зогссон машин сүүлийн байршлаараа, 7 хоногоос хуучин бол мэдээлэлгүй', async () => {
    const p = await read(AT);
    expect(of(p, parked)).toMatchObject({ position: { lat: 46.5 }, moving: false, connection: { status: 'offline', last_message_at: new Date(AT - 3 * DAY).toISOString() } });
    expect(of(p, silent)).toMatchObject({ position: null, connection: { status: 'never_connected', last_message_at: null } });
  });

  it('GPS алдсан ба хожим ирсэн бичлэг', async () => {
    const p = await read(AT);
    expect(of(p, lost)).toMatchObject({ gps_lost: true, moving: false, position: { lat: 48.5 }, no_fix_since: new Date(AT - 20 * MIN).toISOString() });
    expect(of(p, late)).toMatchObject({ moving: true, connection: { status: 'online', last_message_at: new Date(AT - 2 * MIN).toISOString() } });
  });

  it('tenant, ACL, хуудаслалт', async () => {
    const all = await read(AT);
    expect(all.data.map((s) => s.position?.lat)).not.toContain(1);
    expect(all.data.map((s) => s.position?.lat)).not.toContain(49);
    const seen = await read(AT, user(small, 'viewer'));
    expect(seen.data.length).toBeGreaterThan(0);
    expect(seen.data.length).toBeLessThan(all.data.length);
    const ids: string[] = [];
    let after = '';
    do {
      const p = await read(AT, undefined, `&limit=3${after}`);
      ids.push(...p.data.map((s) => s.unit_id));
      after = p.next_cursor ? `&after=${p.next_cursor}` : '';
    } while (after);
    expect(ids).toEqual(all.data.map((s) => s.unit_id));
  });

  it('буруу параметр 400, нэвтрээгүй 401, эрхгүй 403, түүхийн сан унтарсан 503', async () => {
    const boss = user(small, 'owner');
    for (const q of ['', '?at=x', '?at=2026-01-01', `?at=${encodeURIComponent(new Date(Date.now() + 3_600_000).toISOString())}`]) {
      expect((await app.get(`/v1/states/at${q}`, boss)).statusCode, q).toBe(400);
    }
    expect((await app.get(url(AT, '&limit=1001'), boss)).statusCode).toBe(400);
    expect((await app.get(url(AT, '&after=x'), boss)).statusCode).toBe(400);
    expect((await app.get(url(AT))).statusCode).toBe(401);
    expect((await dead.get(url(AT), boss)).statusCode).toBe(503);
    const viewer = user(small, 'viewer');
    await owner.query(`DELETE FROM role_permissions WHERE role_id = $1 AND permission = 'positions.view'`, [viewer.roleId]);
    try {
      expect((await app.get(url(AT), viewer)).statusCode).toBe(403);
    } finally {
      await owner.query(`INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES ($1, $2, 'positions.view')`, [small.tenant.id, viewer.roleId]);
    }
  });
});
