// /v1/alerts (M02, ADR-0019 §6): жагсаалт, шүүлтүүр, хүлээн авах, хариуцуулах, тайлбар, машины эрх.
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type SeedUnit, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
const NIL = '00000000-0000-4000-8000-000000000000';
const PATH = '/v1/alerts';

let api: TestApp;
let owner: Pool;
const user = (login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user('owner');
const limited = user('viewer');

interface Alert {
  id: string;
  severity: string;
  unit: { id: string; name: string };
  acknowledged_at: string | null;
  acknowledged_by: { id: string } | null;
}
interface Detail extends Alert {
  can_act: boolean;
  conditions: unknown[];
  assignee: { id: string; name: string } | null;
  actions: { type: string; user: { id: string }; assignee: { id: string } | null; comment: string | null }[];
}
let seen: SeedUnit;
let hidden: SeedUnit;
let rule: string;

let n = 0;
/** `minutes` минутын өмнө мэдэгдсэн анхааруулга. */
async function add(unit: SeedUnit, minutes: number, severity = 'warning'): Promise<string> {
  n += 1;
  const id = `0a1e0000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  await owner.query(
    `INSERT INTO alerts (tenant_id, id, rule_id, rule_version, rule_name, severity, unit_id, started_at, fired_at,
                         latitude, longitude, max_speed_kmh, late)
     VALUES ($1, $2, $3, 1, 'Хурд', $4, $5, date_trunc('second', now()) - $6 * interval '1 minute',
             date_trunc('second', now()) - $6 * interval '1 minute', 47.9, 106.9, 96.04, false)`,
    [t.tenant.id, id, rule, severity, unit.id, minutes],
  );
  return id;
}
const list = async (q = '', who = boss): Promise<{ data: Alert[]; next_cursor: string | null }> => {
  const r = await api.get(`${PATH}${q}`, who);
  expect(r.statusCode, JSON.stringify(r.json())).toBe(200);
  return r.json() as { data: Alert[]; next_cursor: string | null };
};
const ids = async (q = '', who = boss): Promise<string[]> => (await list(q, who)).data.map((a) => a.id);
const get = async (id: string, who = boss): Promise<Detail> => (await api.get(`${PATH}/${id}`, who)).json() as Detail;
const setRole = (from: string, to: string) =>
  owner.query('UPDATE users SET role_id = (SELECT role_id FROM users WHERE id = $1) WHERE id = $2', [from, to]);

async function clean(): Promise<void> {
  await owner.query('DELETE FROM alert_actions');
  await owner.query('DELETE FROM alerts');
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
  const mine = ((await api.get('/v1/units?limit=1000&fields=id', limited)).json() as { data: { id: string }[] }).data;
  const visible = new Set(mine.map((u) => u.id));
  const alive = t.units.filter((u) => u.status === 'active');
  seen = alive.find((u) => visible.has(u.id)) as SeedUnit;
  hidden = alive.find((u) => !visible.has(u.id)) as SeedUnit;
  expect([seen, hidden].every(Boolean)).toBe(true);
  const made = await api.post('/v1/alert-rules', boss, {
    name: 'Хурд',
    severity: 'warning',
    match: 'all',
    conditions: [{ type: 'speed', over_kmh: 80 }],
    scope: { all: true },
    schedule: null,
    min_duration_s: 0,
    cooldown_s: 0,
  });
  expect(made.statusCode).toBe(201);
  rule = (made.json() as { id: string }).id;
}, 300_000);
beforeEach(clean);
afterAll(async () => {
  await clean();
  await owner.query('DELETE FROM alert_rule_versions');
  await owner.query('DELETE FROM alert_rules');
  await api.close();
  await owner.end();
});

describe('GET /v1/alerts', () => {
  it('шинээс хуучин руу, хуудаслана; шүүлтүүр', async () => {
    const a = await add(seen, 30);
    const b = await add(seen, 20, 'critical');
    const c = await add(hidden, 10, 'info');
    const d = await add(hidden, 10, 'info'); // ижил цагт — id-аар
    expect(await ids()).toEqual([d, c, b, a]);
    const first = await list('?limit=2');
    expect(first.data.map((x) => x.id)).toEqual([d, c]);
    const second = await list(`?limit=2&after=${first.next_cursor ?? ''}`);
    expect(second.data.map((x) => x.id)).toEqual([b, a]);
    expect(second.next_cursor).toBeNull();
    expect(await ids('?severity=critical')).toEqual([b]);
    expect(await ids(`?unit_id=${seen.id}`)).toEqual([b, a]);
    expect(await ids(`?rule_id=${NIL}`)).toEqual([]);
    const from = new Date(Date.now() - 25 * 60_000).toISOString();
    const to = new Date(Date.now() - 15 * 60_000).toISOString();
    expect(await ids(`?from=${from}&to=${to}`)).toEqual([b]);
    expect(first.data[0]).toMatchObject({ rule_name: 'Хурд', max_speed_kmh: 96, location: { lat: 47.9, lon: 106.9 } });
    expect(first.data[0]).toMatchObject({ sensors: [] });
    const low = { name: 'Тэжээл', kind: 'voltage', unit: 'В', op: 'below', limit: 22, value: 21.4 };
    await owner.query('UPDATE alerts SET sensors = $2 WHERE id = $1', [b, JSON.stringify([low])]);
    expect((await api.get(`${PATH}/${b}`, boss)).json()).toMatchObject({ sensors: [low], message: null });
    await owner.query('UPDATE alerts SET message = $2 WHERE id = $1', [b, 'Приус Гараж орчимд']);
    expect((await list()).data.find((x) => x.id === b)).toMatchObject({ message: 'Приус Гараж орчимд' });
    const noFix = await add(seen, 0, 'critical');
    await owner.query('UPDATE alerts SET latitude = NULL, longitude = NULL WHERE id = $1', [noFix]);
    expect((await api.get(`${PATH}/${noFix}`, boss)).json()).toMatchObject({ location: null });
    await owner.query('DELETE FROM alerts WHERE id = $1', [noFix]);
  });

  it('буруу шүүлтүүр, cursor → 400', async () => {
    for (const q of ['?status=x', '?severity=x', '?unit_id=1', '?from=өнөөдөр', '?after=xx', '?limit=0', '?foo=1']) {
      expect((await api.get(`${PATH}${encodeURI(q)}`, boss)).statusCode, q).toBe(400);
    }
  });

  it('бүлгээр хязгаарлагдсан хэрэглэгч зөвхөн өөрийн машиных; тоо нь мөн адил', async () => {
    const a = await add(seen, 5);
    const b = await add(hidden, 5);
    await add(seen, 5, 'info'); // тоонд орохгүй
    await add(seen, 25 * 60); // 24 цагаас хуучин
    expect(await ids('', limited)).not.toContain(b);
    expect(await ids('', limited)).toContain(a);
    expect((await api.get(`${PATH}/${b}`, limited)).statusCode).toBe(404);
    expect((await api.get(`${PATH}/count`, limited)).json()).toEqual({ count: 1 });
    expect((await api.get(`${PATH}/count`, boss)).json()).toEqual({ count: 2 });
  });
});

describe('үйлдэл', () => {
  it('олныг хүлээн авна; давтахад өөрчлөхгүй; түүхэнд үлдэнэ', async () => {
    const a = await add(seen, 5);
    const b = await add(hidden, 4);
    const r = await api.post(`${PATH}/acknowledge`, boss, { ids: [a, b, NIL] });
    expect(r.statusCode).toBe(200);
    expect(new Set((r.json() as { acknowledged_ids: string[] }).acknowledged_ids)).toEqual(new Set([a, b]));
    expect((await api.post(`${PATH}/acknowledge`, boss, { ids: [a] })).json()).toEqual({ acknowledged_ids: [] });
    expect(await ids('?status=new')).toEqual([]);
    expect(await ids('?status=acknowledged')).toEqual([b, a]);
    const d = await get(a);
    expect(d).toMatchObject({ acknowledged_by: { id: boss.id }, conditions: [{ type: 'speed', over_kmh: 80 }], can_act: true });
    expect(d.actions.map((x) => x.type)).toEqual(['acknowledged']);
    expect((await api.get(`${PATH}/count`, boss)).json()).toEqual({ count: 0 });
  });

  it('тайлбар, хариуцагч; машиныг харахгүй хүнд хариуцуулахгүй', async () => {
    const a = await add(hidden, 5);
    const c = await api.post(`${PATH}/${a}/comments`, boss, { comment: '  Жолоочтой ярьсан ' });
    expect(c.statusCode).toBe(201);
    expect((c.json() as Detail).actions[0]).toMatchObject({ type: 'commented', comment: 'Жолоочтой ярьсан' });
    for (const comment of ['', '   ', 'x'.repeat(1001)]) {
      expect((await api.post(`${PATH}/${a}/comments`, boss, { comment })).statusCode).toBe(400);
    }

    const people = (await api.get(`${PATH}/${a}/assignees`, boss)).json() as { data: { id: string }[] };
    expect(people.data.map((x) => x.id)).toContain(boss.id);
    expect(people.data.map((x) => x.id)).not.toContain(limited.id);
    const put = (user_id: string | null) => api.put(`${PATH}/${a}/assignee`, boss, { user_id });
    expect((await put(limited.id)).statusCode).toBe(422);
    expect((await put(NIL)).statusCode).toBe(422);
    expect(((await put(boss.id)).json() as Detail).assignee?.id).toBe(boss.id);
    await put(boss.id); // өөрчлөлтгүй — түүхэнд дахин орохгүй
    const done = (await put(null)).json() as Detail;
    expect(done.assignee).toBeNull();
    expect(done.actions.map((x) => x.type)).toEqual(['commented', 'assigned', 'unassigned']);
  });

  it('зөвхөн харах эрхтэй хүн үйлдэл хийхгүй; хязгаарлагдсан хүн далд машиныхыг хөндөхгүй', async () => {
    const [a, b] = [await add(seen, 5), await add(hidden, 5)];
    expect((await get(a, limited)).can_act).toBe(false);
    const calls = (id: string) => [
      () => api.post(`${PATH}/acknowledge`, limited, { ids: [id] }),
      () => api.post(`${PATH}/${id}/comments`, limited, { comment: 'x' }),
      () => api.put(`${PATH}/${id}/assignee`, limited, { user_id: null }),
      () => api.get(`${PATH}/${id}/assignees`, limited),
    ];
    for (const f of calls(a)) expect((await f()).statusCode).toBe(403);

    const before = await owner.query<{ role_id: string }>('SELECT role_id FROM users WHERE id = $1', [limited.id]);
    await setRole(boss.id, limited.id);
    try {
      const codes: number[] = [];
      for (const f of calls(b)) codes.push((await f()).statusCode);
      expect(codes).toEqual([200, 404, 404, 404]);
      expect((await get(b)).acknowledged_at).toBeNull();
      expect((await api.post(`${PATH}/acknowledge`, limited, { ids: [a] })).json()).toEqual({ acknowledged_ids: [a] });
    } finally {
      await owner.query('UPDATE users SET role_id = $1 WHERE id = $2', [before.rows[0]?.role_id, limited.id]);
    }
  });
});

it('дүрмийг унтраахад үргэлжилж буй анхааруулга дуусна', async () => {
  const a = await add(seen, 5);
  const patch = (version: number, enabled: boolean) =>
    api.patch(`/v1/alert-rules/${rule}`, boss, { version, enabled });
  expect((await patch(1, false)).statusCode).toBe(200);
  expect(((await get(a)) as unknown as { ended_at: string | null }).ended_at).not.toBeNull();
  expect((await patch(2, true)).statusCode).toBe(200);
});
