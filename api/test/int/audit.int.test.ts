// Үйлдлийн бүртгэл (M09): хэн, юуг, ямар утгаас ямар болгосон; нууц утга; шүүлт, хуудаслалт, эрх.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { AuditEntry } from '../../src/audit/audit.controller';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
const seedUser = (login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = seedUser('owner');
let api: TestApp;
let owner: Pool;
let start: string;

const log = async (query = '', as = boss) => {
  const r = await api.get(`/v1/audit-log?from=${start}${query}`, as);
  expect(r.statusCode, r.rawPayload.toString()).toBe(200);
  return r.json() as { data: AuditEntry[]; next_cursor: string | null; timezone: string };
};
const made = async (url: string, body: object, headers?: Record<string, string>) => {
  const r = await api.post(url, boss, body, headers);
  expect(r.statusCode, r.rawPayload.toString()).toBe(201);
  return r.json() as { id: string };
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 'int-audit' });
  await runSeed(owner, seedOpts);
  api = await startApp();
  start = encodeURIComponent((await owner.query<{ at: Date }>('SELECT now() AS at')).rows[0]?.at.toISOString() ?? '');
});
afterAll(async () => {
  await api.close();
  await owner.end();
});

describe('/v1/audit-log', () => {
  it('нэг хүсэлт = нэг бичлэг: хэн, өмнөх ба дараах утга, нэмсэн ба хассан', async () => {
    const role = await made('/v1/roles', { name: 'Ээлж', permissions: ['positions.view', 'history.view'] });
    const patch = { name: 'Шөнийн ээлж', permissions: ['positions.view', 'reports.view'] };
    expect((await api.patch(`/v1/roles/${role.id}`, boss, patch)).statusCode).toBe(200);
    // Юу ч өөрчлөгдөөгүй хадгалалт бичлэг үүсгэхгүй.
    expect((await api.patch(`/v1/roles/${role.id}`, boss, patch)).statusCode).toBe(200);
    expect((await api.delete(`/v1/roles/${role.id}`, boss)).statusCode).toBe(204);

    const { data, timezone } = await log(`&object_type=role&object_id=${role.id}`);
    expect(timezone).toBe(t.tenant.timezone);
    expect(data.map((e) => e.action)).toEqual(['delete', 'update', 'create']);
    expect(data[1]).toMatchObject({
      actor: { kind: 'user', id: boss.id, name: boss.displayName },
      object: { type: 'role', id: role.id, name: 'Шөнийн ээлж' },
    });
    const p = (id: string) => ({ id, name: id });
    expect(data[1]?.changes).toEqual(
      expect.arrayContaining([
        { field: 'name', old: 'Ээлж', new: 'Шөнийн ээлж' },
        { field: 'permissions', added: [p('reports.view')], removed: [p('history.view')], added_count: 1, removed_count: 1 },
      ]),
    );
    expect(data[1]?.changes).toHaveLength(2);
  });

  it('утас, түлхүүрийн утга гарахгүй; API түлхүүрийн үйлдэл түлхүүрийнхээ нэрээр', async () => {
    const d = await made('/v1/drivers', { name: 'Аудит Жолооч', phone: '99887766' });
    expect((await api.patch(`/v1/drivers/${d.id}`, boss, { phone: '99887755' })).statusCode).toBe(200);
    const driver = await log(`&object_id=${d.id}`);
    expect(driver.data[0]).toMatchObject({ action: 'update', changes: [{ field: 'phone' }] });
    expect(driver.data[0]?.changes[0]).toEqual({ field: 'phone' });
    expect(JSON.stringify(driver)).not.toMatch(/998877/);

    const r = (await api.post('/v1/api-keys', boss, { name: 'TMS аудит', scopes: ['orders:read'] })).json() as { api_key: { id: string }; key: string };
    const keys = await log(`&object_id=${r.api_key.id}`);
    expect(keys.data[0]).toMatchObject({ action: 'create', object: { type: 'api_key', name: 'TMS аудит' } });
    expect(JSON.stringify(keys)).not.toContain(r.key.slice(-12));
    expect((await api.delete(`/v1/api-keys/${r.api_key.id}`, boss)).statusCode).toBe(204);
    expect((await log(`&object_id=${r.api_key.id}`)).data[0]?.action).toBe('delete');
    await api.delete(`/v1/drivers/${d.id}`, boss);
  });

  it('зэрэг хүсэлтүүд хэнийх нь андуурагдахгүй', async () => {
    const other = seedUser('dispatcher');
    const make = async (i: number) => {
      const as = i % 2 ? other : boss;
      const r = await api.post('/v1/drivers', as, { name: `Зэрэг ${String(i)}` });
      expect(r.statusCode, r.rawPayload.toString()).toBe(201);
      return { id: (r.json() as { id: string }).id, as };
    };
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) => make(i)));
    const { data } = await log('&object_type=driver&action=create&q=%D0%97%D1%8D%D1%80%D1%8D%D0%B3&limit=50');
    for (const x of all) expect(data.find((e) => e.object.id === x.id)?.actor.id).toBe(x.as.id);
    // Хуудаслалт: давхардахгүй, алгасахгүй.
    const seen: string[] = [];
    for (let after = '', i = 0; i < 10; i += 1) {
      const page = await log(`&object_type=driver&action=create&limit=5${after}`);
      seen.push(...page.data.map((e) => e.id));
      if (!page.next_cursor) break;
      after = `&after=${page.next_cursor}`;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBeGreaterThanOrEqual(12);
    expect((await log(`&actor_id=${other.id}`)).data.every((e) => e.actor.id === other.id)).toBe(true);
    await Promise.all(all.map((x) => api.delete(`/v1/drivers/${x.id}`, boss)));
  });

  it('эрх: хэрэглэгч удирдаггүй хүнд хаалттай; өөрт хаалттай төрлийг харуулахгүй; буруу шүүлт 400', async () => {
    expect((await api.get('/v1/audit-log', seedUser('dispatcher'))).statusCode).toBe(403);
    expect((await api.get('/v1/audit-log')).statusCode).toBe(401);
    for (const q of ['object_type=x', 'after=x', 'from=x', 'limit=0', 'actor_id=x', 'foo=1', 'from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z']) {
      expect((await api.get(`/v1/audit-log?${q}`, boss)).statusCode, q).toBe(400);
    }
    const d = await made('/v1/drivers', { name: 'Далд' });
    const viewer = seedUser('viewer');
    const role = await made('/v1/roles', { name: 'Зөвхөн хэрэглэгч', permissions: ['users.manage'] });
    const before = (await owner.query<{ role_id: string; unit_access: string }>('SELECT role_id, unit_access FROM users WHERE id = $1', [viewer.id])).rows[0];
    await owner.query(`UPDATE users SET role_id = $2, unit_access = 'all' WHERE id = $1`, [viewer.id, role.id]);
    try {
      expect((await log(`&object_id=${d.id}`, viewer)).data).toEqual([]);
      expect((await log('&object_type=driver', viewer)).data).toEqual([]);
      expect((await log(`&object_id=${role.id}`, viewer)).data).toHaveLength(1);
      // Хүсэлтээс гадуурх бичилт — «систем».
      expect((await log(`&object_id=${viewer.id}`, viewer)).data[0]?.actor).toEqual({ kind: 'system', id: null, name: null });
    } finally {
      await owner.query('UPDATE users SET role_id = $2, unit_access = $3 WHERE id = $1', [viewer.id, before?.role_id, before?.unit_access]);
      await api.delete(`/v1/roles/${role.id}`, boss);
      await api.delete(`/v1/drivers/${d.id}`, boss);
    }
  });
});
