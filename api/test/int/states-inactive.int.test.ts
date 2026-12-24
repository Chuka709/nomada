// GET /v1/states/inactive (M08): идэвхтэй, төхөөрөмжтэй боловч удаан чимээгүй машинууд; ACL ба tenant хэвээр.
import Redis from 'iovalkey';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { stateKey } from '../../src/state/state-store';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const DAY = 86_400_000;

let api: TestApp;
let owner: Pool;
let valkey: Redis;
/** small-ийн нэр дэвшигчид (идэвхтэй + идэвхтэй төхөөрөмж) — бусад тест төхөөрөмж салгаж болох тул сангаас. */
let candidates: string[];
let fresh: string;
let stale: string;
/** Тестийн өмнөх суурилуулсан цаг — бусад тест файлд нөлөөлөхгүйн тулд сэргээнэ. */
let original: { id: string; installed_at: Date }[] = [];

const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};

interface Page {
  data: { unit_id: string; connection: { status: string; last_message_at: string | null }; silent_since: string }[];
  next_cursor: string | null;
}

async function all(t: TenantSeed, login: string, query: string): Promise<Page['data']> {
  const out: Page['data'] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 100; i++) {
    const after: string = cursor ? `&after=${cursor}` : '';
    const res = await api.get(`/v1/states/inactive?limit=3${query}${after}`, user(t, login));
    expect(res.statusCode).toBe(200);
    const page = res.json() as Page;
    out.push(...page.data);
    cursor = page.next_cursor;
    if (!cursor) return out;
  }
  throw new Error('cursor дуусахгүй байна');
}

async function candidatesOf(t: TenantSeed): Promise<string[]> {
  const { rows } = await owner.query<{ id: string }>(
    `SELECT u.id::text FROM units u
      WHERE u.tenant_id = $1 AND u.status = 'active'
        AND EXISTS (SELECT 1 FROM devices d WHERE d.tenant_id = u.tenant_id AND d.unit_id = u.id AND d.removed_at IS NULL)
      ORDER BY u.id`,
    [t.tenant.id],
  );
  return rows.map((r) => r.id);
}

function unitsUnder(t: TenantSeed, groupIds: readonly string[]): Set<string> {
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
  return new Set(t.members.filter((m) => set.has(m.groupId)).map((m) => m.unitId));
}

const seen = async (unitId: string, ms: number): Promise<void> => {
  await valkey.hset(stateKey(small.tenant.id, unitId), { seen_ms: String(ms) });
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  candidates = await candidatesOf(small);
  if (candidates.length < 3) throw new Error('seed-д идэвхтэй машин дутуу');
  [fresh = '', stale = ''] = candidates;

  valkey = new Redis(inject('valkeyUrl'));
  for (const id of candidates) await valkey.del(stateKey(small.tenant.id, id));
  for (const id of await candidatesOf(medium)) await valkey.del(stateKey(medium.tenant.id, id));
  const now = Date.now();
  await seen(fresh, now - 60_000);
  await seen(stale, now - 10 * DAY);
  // Бүх нэр дэвшигчийн төхөөрөмжийг 30 хоногийн өмнө суурилуулсан болгоно (seed-ийн огноо санамсаргүй).
  original = (
    await owner.query<{ id: string; installed_at: Date }>(
      `SELECT id::text, installed_at FROM devices WHERE tenant_id = ANY($1::uuid[]) AND removed_at IS NULL`,
      [[small.tenant.id, medium.tenant.id]],
    )
  ).rows;
  await owner.query(
    `UPDATE devices SET installed_at = now() - interval '30 days' WHERE tenant_id = ANY($1::uuid[]) AND removed_at IS NULL`,
    [[small.tenant.id, medium.tenant.id]],
  );
  // Түр зогсоосон/идэвхгүй машин чимээгүй байх нь хэвийн — жагсаалтад орохгүй.
  const off = small.units.find((u) => u.status !== 'active');
  if (off) await seen(off.id, now - 30 * DAY);
  api = await startApp();
}, 120_000);

afterAll(async () => {
  await owner.query(
    `UPDATE devices d SET installed_at = o.installed_at
       FROM unnest($1::uuid[], $2::timestamptz[]) AS o (id, installed_at) WHERE d.id = o.id`,
    [original.map((r) => r.id), original.map((r) => r.installed_at)],
  );
  await api.close();
  await valkey.quit();
  await owner.end();
});

describe('GET /v1/states/inactive', () => {
  it('анхдагч 3 хоног: шинэ мессежтэйг хасна, хуучин ба огт холбогдоогүйг cursor-оор яг нэг удаа', async () => {
    const got = await all(small, 'owner', '');
    const ids = got.map((s) => s.unit_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual(candidates.filter((id) => id !== fresh).sort());
    const s = got.find((x) => x.unit_id === stale);
    expect(s?.connection.status).toBe('offline');
    expect(s?.connection.last_message_at).not.toBeNull();
    expect(s?.silent_since).toBe(s?.connection.last_message_at);
    const never = got.find((x) => x.unit_id !== stale);
    // Огт холбогдоогүй бол төхөөрөмж суурилуулсан цагаас.
    expect(Math.abs(Date.now() - 30 * DAY - Date.parse(never?.silent_since ?? ''))).toBeLessThan(DAY);
    expect(never?.connection).toEqual({ status: 'never_connected', last_message_at: null });
  });

  it('inactive_days=30: 10 хоногийн өмнөх мессежтэй машин орохгүй', async () => {
    const ids = (await all(small, 'owner', '&inactive_days=30')).map((s) => s.unit_id);
    expect(ids).not.toContain(stale);
    expect(ids).not.toContain(fresh);
    expect(ids).toHaveLength(candidates.length - 2);
  });

  it('дөнгөж суурилуулсан, хараахан холбогдоогүй төхөөрөмж идэвхгүйд орохгүй', async () => {
    const recent = candidates[2] ?? '';
    await owner.query(
      `UPDATE devices SET installed_at = now() - interval '1 day' WHERE tenant_id = $1 AND unit_id = $2 AND removed_at IS NULL`,
      [small.tenant.id, recent],
    );
    try {
      expect((await all(small, 'owner', '')).map((s) => s.unit_id)).not.toContain(recent);
    } finally {
      await owner.query(
        `UPDATE devices SET installed_at = now() - interval '30 days' WHERE tenant_id = $1 AND unit_id = $2 AND removed_at IS NULL`,
        [small.tenant.id, recent],
      );
    }
  });

  it('харагч зөвхөн олгосон бүлгийнхийг; өөр tenant-ийн машин хэзээ ч гарахгүй', async () => {
    const viewer = user(medium, 'viewer');
    const allowed = unitsUnder(medium, viewer.groupIds);
    const expected = (await candidatesOf(medium)).filter((id) => allowed.has(id)).sort();
    expect(expected.length).toBeGreaterThan(0);
    expect((await all(medium, 'viewer', '')).map((x) => x.unit_id).sort()).toEqual(expected);
    const foreign = new Set(medium.units.map((u) => u.id));
    for (const x of await all(small, 'owner', '')) expect(foreign.has(x.unit_id)).toBe(false);
  });

  it('буруу параметр → 400; positions.view эрхгүй → 403; token-гүй → 401', async () => {
    const o = user(small, 'owner');
    for (const q of ['inactive_days=0', 'inactive_days=366', 'inactive_days=x', 'limit=0']) {
      expect((await api.get(`/v1/states/inactive?${q}`, o)).statusCode, q).toBe(400);
    }
    expect((await api.get('/v1/states/inactive')).statusCode).toBe(401);
    const viewer = user(small, 'viewer');
    await owner.query(`DELETE FROM role_permissions WHERE role_id = $1 AND permission = 'positions.view'`, [
      viewer.roleId,
    ]);
    try {
      expect((await api.get('/v1/states/inactive', viewer)).statusCode).toBe(403);
    } finally {
      await owner.query(
        `INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES ($1, $2, 'positions.view')`,
        [small.tenant.id, viewer.roleId],
      );
    }
  });
});
