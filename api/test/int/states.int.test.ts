// GET /v1/states: зөвхөн хэрэглэгчийн ACL-ээр харах машинууд, зөвхөн өөрийн tenant-ийн Valkey түлхүүр.
import Redis from 'iovalkey';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { stateKey } from '../../src/state/state-store';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const seed = buildSeed();
const [small, medium] = seed as [TenantSeed, TenantSeed, ...TenantSeed[]];

let api: TestApp;
let owner: Pool;
let valkey: Redis;

const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};

interface Page {
  data: { unit_id: string; position: { lat: number } | null; connection: { status: string } }[];
  next_cursor: string | null;
}

/** Бүх хуудсыг cursor-оор дагаж уншина. */
async function all(t: TenantSeed, login: string, query = ''): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 100; i++) {
    const after: string = cursor ? `&after=${cursor}` : '';
    const res = await api.get(`/v1/states?limit=7${query}${after}`, user(t, login));
    expect(res.statusCode).toBe(200);
    const page = res.json() as Page;
    ids.push(...page.data.map((s) => s.unit_id));
    cursor = page.next_cursor;
    if (!cursor) return ids;
  }
  throw new Error('cursor дуусахгүй байна');
}

function unitsUnder(t: TenantSeed, groupIds: readonly string[]): string[] {
  const set = new Set(groupIds);
  for (let grew = true; grew; ) {
    grew = false;
    for (const g of t.groups) {
      if (g.parentId && set.has(g.parentId) && !set.has(g.id)) {
        set.add(g.id);
        grew = true;
      }
    }
  }
  return [...new Set(t.members.filter((m) => set.has(m.groupId)).map((m) => m.unitId))].sort();
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  valkey = new Redis(inject('valkeyUrl'));
  const now = Date.now();
  const pos = JSON.stringify({
    lat: 47.9,
    lon: 106.9,
    speed_kmh: 10,
    device_time: new Date(now - 5_000).toISOString(),
    server_time: new Date(now - 4_000).toISOString(),
    protocol: 'teltonika',
    ignition: true,
  });
  for (const u of small.units.slice(0, 5)) {
    await valkey.hset(stateKey(small.tenant.id, u.id), { pos, device_ms: String(now - 5_000), seen_ms: String(now) });
  }
  // Өөр tenant-ийн машины төлөвийг small-ийн түлхүүрээр — ACL-ээр хэзээ ч гарах ёсгүй.
  const foreign = medium.units[0];
  if (foreign) await valkey.hset(stateKey(small.tenant.id, foreign.id), { pos, seen_ms: String(now) });
  api = await startApp();
});

afterAll(async () => {
  await api.close();
  valkey.disconnect();
  await owner.end();
});

describe('GET /v1/states', () => {
  it('эзэн бүх машиныг cursor-оор яг нэг удаа; төлөвтэй нь Valkey-ээс', async () => {
    const ids = await all(small, 'owner');
    expect(ids).toEqual(small.units.map((u) => u.id).sort());
    const first = (await api.get('/v1/states?limit=1000', user(small, 'owner'))).json() as Page;
    const withPos = first.data.filter((s) => s.position !== null).map((s) => s.unit_id);
    expect(withPos.sort()).toEqual(small.units.slice(0, 5).map((u) => u.id).sort());
    expect(first.data.find((s) => s.position === null)?.connection.status).toBe('never_connected');
    expect(first.next_cursor).toBeNull();
  });

  it('харагч зөвхөн олгосон бүлэг ба дэд бүлгийнхийг', async () => {
    const viewer = user(medium, 'viewer');
    const expected = unitsUnder(medium, viewer.groupIds);
    expect(expected.length).toBeGreaterThan(0);
    expect(await all(medium, 'viewer')).toEqual(expected);
  });

  it('group_id шүүлтүүр; өөр tenant-ийн эсвэл үл мэдэгдэх бүлэг → хоосон', async () => {
    const root = medium.groups.find((g) => g.parentId === null);
    if (!root) throw new Error('бүлэг алга');
    expect(await all(medium, 'owner', `&group_id=${root.id.toUpperCase()}`)).toEqual(unitsUnder(medium, [root.id]));
    const foreignGroup = small.groups[0];
    if (!foreignGroup) throw new Error('бүлэг алга');
    expect(await all(medium, 'owner', `&group_id=${foreignGroup.id}`)).toEqual([]);
  });

  it('асаалтын утас холбогдоогүй машин (ignition_sensor = none) → ignition null', async () => {
    const [on, off] = small.units;
    if (!on || !off) throw new Error('машин алга');
    await owner.query(`UPDATE units SET ignition_sensor = 'none' WHERE id = $1`, [off.id]);
    try {
      const page = (await api.get('/v1/states?limit=1000', user(small, 'owner'))).json() as Page;
      const ign = (id: string) => (page.data.find((s) => s.unit_id === id) as { ignition?: unknown } | undefined)?.ignition;
      expect(ign(on.id)).toBe(true);
      expect(ign(off.id)).toBeNull();
    } finally {
      await owner.query(`UPDATE units SET ignition_sensor = 'connected' WHERE id = $1`, [off.id]);
    }
  });

  it('positions.view эрхгүй → 403', async () => {
    const viewer = user(small, 'viewer');
    await owner.query(`DELETE FROM role_permissions WHERE role_id = $1 AND permission = 'positions.view'`, [
      viewer.roleId,
    ]);
    try {
      expect((await api.get('/v1/states', viewer)).statusCode).toBe(403);
    } finally {
      await owner.query(
        `INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES ($1, $2, 'positions.view')`,
        [small.tenant.id, viewer.roleId],
      );
    }
  });

  it('буруу параметр → 400, token-гүй → 401', async () => {
    const o = user(small, 'owner');
    for (const q of ['limit=0', 'limit=1001', 'limit=abc', 'group_id=x', 'after=bm90LWEtdXVpZA', `after=${'a'.repeat(513)}`]) {
      expect((await api.get(`/v1/states?${q}`, o)).statusCode, q).toBe(400);
    }
    expect((await api.get('/v1/states')).statusCode).toBe(401);
  });

  it('нэг машины төлөв: төлөвтэй, холбогдоогүй; ACL-гүй, өөр tenant → 404; буруу id → 400', async () => {
    const o = user(small, 'owner');
    const [live, silent] = [small.units[0], small.units[6]];
    const get = async (id: string | undefined, who = o) => api.get(`/v1/units/${String(id)}/state`, who);
    const on = await get(live?.id.toUpperCase());
    expect(on.statusCode).toBe(200);
    expect(on.json()).toMatchObject({ unit_id: live?.id, connection: { status: 'online' }, position: { lat: 47.9 } });
    expect((await get(silent?.id)).json()).toMatchObject({ position: null, connection: { status: 'never_connected' } });
    // Өөр tenant-ийн машины төлөв small-ийн түлхүүрт байсан ч (beforeAll) гарахгүй.
    expect((await get(medium.units[0]?.id)).statusCode).toBe(404);
    const viewer = user(medium, 'viewer');
    const seen = new Set(unitsUnder(medium, viewer.groupIds));
    expect((await get(medium.units.find((u) => !seen.has(u.id))?.id, viewer)).statusCode).toBe(404);
    expect((await get('x')).statusCode).toBe(400);
  });

  it('Valkey хүрэхгүй бол удаан хүлээлгүй ClickHouse-оос (503 нь states-fallback-д)', async () => {
    const down = await startApp({ VALKEY_URL: 'redis://127.0.0.1:1', VALKEY_CONNECT_TIMEOUT_MS: '200' });
    try {
      const started = Date.now();
      const res = await down.get('/v1/states', user(small, 'owner'));
      expect(res.statusCode).toBe(200);
      expect(res.headers['x-state-source']).toBe('clickhouse');
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      await down.close();
    }
  });
});
