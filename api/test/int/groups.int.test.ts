// /v1/groups (M06, M09): харагдах бүлэг (бүх эрхтэй — бүгд, бүлгээр хязгаарлагдсан — өөрийн мод), шууд гишүүн
// машины тоо, дэд бүлгийн машинтай/гүй, keyset хуудаслалт.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const seeds = buildSeed();
// Дэд бүлэгтэй (≥ 3 бүлэг) tenant.
const t = seeds.find((s) => s.groups.length > 2) as TenantSeed;

let api: TestApp;
let owner: Pool;

const user = (login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
interface G {
  id: string;
  name: string;
  parent_id: string | null;
  unit_count: number;
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
}, 300_000);

afterAll(async () => {
  await api.close();
  await owner.end();
});

describe('/v1/groups', () => {
  it('эзэн: бүх бүлэг нэрээр, шууд гишүүний тоо сантай тэнцүү; хуудаслалт давхардалгүй', async () => {
    const o = user('owner');
    const all = (await api.get('/v1/groups?limit=1000', o)).json() as { data: G[]; next_cursor: string | null };
    expect(all.data.map((g) => g.id).sort()).toEqual(t.groups.map((g) => g.id).sort());
    expect(all.next_cursor).toBeNull();
    const order = await owner.query<{ id: string }>(
      'SELECT id::text AS id FROM unit_groups WHERE tenant_id = $1 ORDER BY name, id',
      [t.tenant.id],
    );
    expect(all.data.map((g) => g.id)).toEqual(order.rows.map((r) => r.id));
    const { rows } = await owner.query<{ id: string; n: number }>(
      `SELECT m.group_id::text AS id, count(*)::int AS n FROM unit_group_members m
         JOIN units u ON u.tenant_id = m.tenant_id AND u.id = m.unit_id AND u.status <> 'deleted'
        WHERE m.tenant_id = $1 GROUP BY m.group_id`,
      [t.tenant.id],
    );
    const counts = new Map(rows.map((r) => [r.id, r.n]));
    for (const g of all.data) expect(g.unit_count).toBe(counts.get(g.id) ?? 0);

    const seen: string[] = [];
    let after: string | null = null;
    do {
      const url: string = `/v1/groups?limit=1${after ? `&after=${after}` : ''}`;
      const page = (await api.get(url, o)).json() as { data: G[]; next_cursor: string | null };
      seen.push(...page.data.map((g) => g.id));
      after = page.next_cursor;
    } while (after);
    expect(seen).toEqual(all.data.map((g) => g.id));
    expect((await api.get('/v1/groups?after=xx', o)).statusCode).toBe(400);
  });

  it('бүлгээр хязгаарлагдсан: өөрийн мод л харагдана, дээд бүлгийн ID задрахгүй; бусад → 404', async () => {
    const v = user('viewer');
    const own = new Set(v.groupIds);
    // Харагдах: олгосон бүлэг ба бүх дэд бүлэг.
    const visible = new Set(own);
    for (let changed = true; changed; ) {
      changed = false;
      for (const g of t.groups) {
        if (g.parentId && visible.has(g.parentId) && !visible.has(g.id)) {
          visible.add(g.id);
          changed = true;
        }
      }
    }
    const list = (await api.get('/v1/groups?limit=1000', v)).json() as { data: G[] };
    expect(list.data.map((g) => g.id).sort()).toEqual([...visible].sort());
    for (const g of list.data) {
      if (own.has(g.id)) expect(g.parent_id).toBeNull();
      else expect(visible.has(g.parent_id ?? '')).toBe(true);
    }
    const hidden = t.groups.find((g) => !visible.has(g.id));
    if (!hidden) throw new Error('seed: харагдахгүй бүлэг алга');
    expect((await api.get(`/v1/groups/${hidden.id}`, v)).statusCode).toBe(404);
    expect((await api.get(`/v1/groups/${hidden.id}/units`, v)).statusCode).toBe(404);
    expect((await api.get('/v1/groups/not-a-uuid', v)).statusCode).toBe(400);
  });

  it('бүлгийн машинууд: анхдагч дэд бүлгийнхтэй, recursive=false — зөвхөн шууд гишүүн', async () => {
    const o = user('owner');
    const parent = t.groups.find((g) => t.groups.some((c) => c.parentId === g.id));
    if (!parent) throw new Error('seed: дэд бүлэгтэй бүлэг алга');
    const one = (await api.get(`/v1/groups/${parent.id}`, o)).json() as G;
    const ids = async (q: string): Promise<string[]> => {
      const res = await api.get(`/v1/groups/${parent.id}/units?limit=1000${q}`, o);
      expect(res.statusCode).toBe(200);
      return (res.json() as { data: { id: string }[] }).data.map((u) => u.id).sort();
    };
    const direct = await ids('&recursive=false');
    const deep = await ids('');
    expect(direct).toHaveLength(one.unit_count);
    expect(deep.length).toBeGreaterThanOrEqual(direct.length);
    const { rows } = await owner.query<{ id: string }>(
      `WITH RECURSIVE g AS (SELECT id FROM unit_groups WHERE tenant_id = $1 AND id = $2
                            UNION SELECT c.id FROM unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = $1)
       SELECT DISTINCT u.id::text AS id FROM unit_group_members m JOIN g ON g.id = m.group_id
         JOIN units u ON u.tenant_id = m.tenant_id AND u.id = m.unit_id AND u.status <> 'deleted'
        WHERE m.tenant_id = $1`,
      [t.tenant.id, parent.id],
    );
    expect(deep).toEqual(rows.map((r) => r.id).sort());
    expect((await api.get(`/v1/groups/${parent.id}/units?recursive=maybe`, o)).statusCode).toBe(400);
  });

  it('бичих: үүсгэх, нэр/дээд бүлэг солих, давталтгүй, external_id давхардал, дэд бүлэгтэйг устгахгүй', async () => {
    const o = user('owner');
    const made: string[] = [];
    try {
      const root = await api.post('/v1/groups', o, { name: '  Туршилт-эх ', external_id: 'grp-test-root' });
      expect(root.statusCode).toBe(201);
      const r = root.json() as G;
      made.push(r.id);
      expect(r).toMatchObject({ name: 'Туршилт-эх', parent_id: null, unit_count: 0 });
      const child = (await api.post('/v1/groups', o, { name: 'Туршилт-дэд', parent_id: r.id })).json() as G;
      made.push(child.id);
      expect(child.parent_id).toBe(r.id);

      expect((await api.patch(`/v1/groups/${r.id}`, o, { name: 'Туршилт-эх 2' })).json()).toMatchObject({
        name: 'Туршилт-эх 2',
      });
      // Давталт: өөрийгөө эсвэл дэд бүлгээ дээд бүлэг болгох.
      expect((await api.patch(`/v1/groups/${r.id}`, o, { parent_id: child.id })).statusCode).toBe(400);
      expect((await api.patch(`/v1/groups/${r.id}`, o, { parent_id: r.id })).statusCode).toBe(400);
      // external_id давхардал, хоосон нэр, үл мэдэгдэх дээд бүлэг, хоосон body.
      expect((await api.post('/v1/groups', o, { name: 'x', external_id: 'grp-test-root' })).statusCode).toBe(409);
      expect((await api.post('/v1/groups', o, { name: '  ' })).statusCode).toBe(400);
      const nil = '00000000-0000-4000-8000-000000000000';
      expect((await api.post('/v1/groups', o, { name: 'x', parent_id: nil })).statusCode).toBe(400);
      expect((await api.patch(`/v1/groups/${r.id}`, o, {})).statusCode).toBe(400);

      expect((await api.delete(`/v1/groups/${r.id}`, o)).statusCode).toBe(409);
      // Дэд бүлгийг үндсэн түвшинд зөөгөөд эхийг устгана.
      expect((await api.patch(`/v1/groups/${child.id}`, o, { parent_id: null })).json()).toMatchObject({
        parent_id: null,
      });
      expect((await api.delete(`/v1/groups/${r.id}`, o)).statusCode).toBe(204);
      expect((await api.get(`/v1/groups/${r.id}`, o)).statusCode).toBe(404);
      expect((await api.delete(`/v1/groups/${child.id}`, o)).statusCode).toBe(204);
    } finally {
      await owner.query('DELETE FROM unit_groups WHERE tenant_id = $1 AND id = ANY($2::uuid[])', [
        t.tenant.id,
        made.reverse(),
      ]);
    }
  });

  it('гишүүнчлэл: машин нэмэх (давтахад 0), хасах, үл мэдэгдэх машин → 400, units.configure эрхгүй → 403', async () => {
    const o = user('owner');
    const g = (await api.post('/v1/groups', o, { name: 'Туршилт-гишүүн' })).json() as G;
    try {
      const units = t.units.filter((u) => u.status === 'active').slice(0, 2);
      const ids = units.map((u) => u.id);
      expect((await api.post(`/v1/groups/${g.id}/units`, o, { unit_ids: ids })).json()).toEqual({ added: 2 });
      expect((await api.post(`/v1/groups/${g.id}/units`, o, { unit_ids: ids })).json()).toEqual({ added: 0 });
      expect(((await api.get(`/v1/groups/${g.id}`, o)).json() as G).unit_count).toBe(2);
      const nil = '00000000-0000-4000-8000-000000000000';
      expect((await api.post(`/v1/groups/${g.id}/units`, o, { unit_ids: [nil] })).statusCode).toBe(400);
      expect((await api.post(`/v1/groups/${g.id}/units`, o, { unit_ids: [ids[0], ids[0]] })).statusCode).toBe(400);
      expect((await api.delete(`/v1/groups/${g.id}/units/${ids[0] ?? ''}`, o)).statusCode).toBe(204);
      expect((await api.delete(`/v1/groups/${g.id}/units/${ids[0] ?? ''}`, o)).statusCode).toBe(404);
      expect(((await api.get(`/v1/groups/${g.id}`, o)).json() as G).unit_count).toBe(1);

      const v = user('viewer');
      expect((await api.post('/v1/groups', v, { name: 'x', parent_id: g.id })).statusCode).toBe(403);
      expect((await api.post(`/v1/groups/${g.id}/units`, v, { unit_ids: ids })).statusCode).toBe(403);
    } finally {
      await owner.query('DELETE FROM unit_groups WHERE tenant_id = $1 AND id = $2', [t.tenant.id, g.id]);
    }
  });

  it('бүлгээр хязгаарлагдсан, тохируулах эрхтэй: зөвхөн өөрийн модонд, оноосон бүлгээ зөөх/устгахгүй', async () => {
    const v = user('viewer');
    const granted = v.groupIds[0];
    const hidden = t.groups.find((g) => g.id !== granted && g.parentId !== granted);
    if (!granted || !hidden) throw new Error('seed');
    // Харагчийг түр паркийн менежер болгоно (бүлгийн хязгаар хэвээр).
    const { rows } = await owner.query<{ role_id: string }>('SELECT role_id::text FROM users WHERE id = $1', [v.id]);
    await owner.query(
      `UPDATE users SET role_id = (SELECT id FROM roles WHERE tenant_id = $1 AND builtin = 'fleet_manager') WHERE id = $2`,
      [t.tenant.id, v.id],
    );
    const made: string[] = [];
    try {
      expect((await api.post('/v1/groups', v, { name: 'Үндсэн' })).statusCode).toBe(400);
      expect((await api.post('/v1/groups', v, { name: 'x', parent_id: hidden.id })).statusCode).toBe(400);
      const sub = await api.post('/v1/groups', v, { name: 'Харагчийн дэд', parent_id: granted });
      expect(sub.statusCode).toBe(201);
      made.push((sub.json() as G).id);
      expect((await api.patch(`/v1/groups/${granted}`, v, { parent_id: made[0] })).statusCode).toBe(403);
      expect((await api.patch(`/v1/groups/${granted}`, v, { parent_id: null })).statusCode).toBe(403);
      expect((await api.delete(`/v1/groups/${granted}`, v)).statusCode).toBe(403);
      expect((await api.patch(`/v1/groups/${made[0] ?? ''}`, v, { parent_id: null })).statusCode).toBe(400);
      expect((await api.patch(`/v1/groups/${hidden.id}`, v, { name: 'x' })).statusCode).toBe(404);
      // Харагдахгүй машиныг нэмэх → 400.
      const visible = new Set(
        ((await api.get('/v1/units?limit=1000&fields=id', v)).json() as { data: { id: string }[] }).data.map((u) => u.id),
      );
      const foreign = t.units.find((u) => u.status === 'active' && !visible.has(u.id));
      if (foreign) {
        expect((await api.post(`/v1/groups/${made[0] ?? ''}/units`, v, { unit_ids: [foreign.id] })).statusCode).toBe(400);
      }
      expect((await api.delete(`/v1/groups/${made[0] ?? ''}`, v)).statusCode).toBe(204);
      made.length = 0;
    } finally {
      await owner.query('UPDATE users SET role_id = $2 WHERE id = $1', [v.id, rows[0]?.role_id]);
      if (made.length > 0) {
        await owner.query('DELETE FROM unit_groups WHERE tenant_id = $1 AND id = ANY($2::uuid[])', [t.tenant.id, made]);
      }
    }
  });
});
