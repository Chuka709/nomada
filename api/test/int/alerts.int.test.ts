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
  steps: { text: string; done: { at: string; user: { id: string } } | null }[];
  assignee: { id: string; name: string } | null;
  actions: { type: string; user: { id: string }; assignee: { id: string } | null; comment: string | null; step_done: boolean | null }[];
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
    expect((await api.get(`${PATH}/count`, limited)).json()).toMatchObject({ count: 1 });
    expect((await api.get(`${PATH}/count`, boss)).json()).toMatchObject({ count: 2 });
  });
});

describe('GET /v1/alerts/groups', () => {
  interface Group {
    latest: Alert;
    count: number;
    new_count: number;
    first_at: string;
  }
  const groups = async (q = '', who = boss) => {
    const r = await api.get(`${PATH}/groups${q}`, who);
    expect(r.statusCode, JSON.stringify(r.json())).toBe(200);
    return r.json() as { data: Group[]; next_cursor: string | null };
  };
  const brief = (g: Group[]) => g.map((x) => [x.latest.id, x.count, x.new_count]);
  /** Улаанбаатарын цагаар мэдэгдсэн. */
  const addAt = async (unit: SeedUnit, local: string, severity = 'warning') => {
    const id = await add(unit, 0, severity);
    await owner.query('UPDATE alerts SET started_at = $2, fired_at = $2 WHERE id = $1', [id, `${local}+08:00`]);
    return id;
  };

  it('машин, дүрэм, түвшин, өдрөөр; хуудаслахад бүлэг тасрахгүй', async () => {
    const day = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const prev = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
    const old = await addAt(seen, `${prev}T23:59:00`);
    const a = await addAt(seen, `${day}T00:01:00`);
    const b = await addAt(hidden, `${day}T09:00:00`);
    const c = await addAt(seen, `${day}T10:00:00`, 'critical');
    const d = await addAt(seen, `${day}T11:00:00`);
    const tz = 'timezone=Asia/Ulaanbaatar';
    const all = await groups(`?${tz}`);
    expect(brief(all.data)).toEqual([[d, 2, 2], [c, 1, 1], [b, 1, 1], [old, 1, 1]]);
    expect(all.data[0]?.first_at).toBe(new Date(`${day}T00:01:00+08:00`).toISOString());
    // UTC-ээр шөнө дундын хоёр тал нэг өдөр.
    expect(brief((await groups('?timezone=UTC&severity=warning')).data)).toEqual([[d, 1, 1], [b, 1, 1], [a, 2, 2]]);

    const paged: Group[] = [];
    let after = '';
    for (let i = 0; i < 4; i += 1) {
      const page = await groups(`?${tz}&limit=1${after}`);
      paged.push(...page.data);
      after = `&after=${page.next_cursor ?? ''}`;
      if (page.next_cursor === null) break;
    }
    expect(paged).toEqual(all.data);

    await api.post(`${PATH}/acknowledge`, boss, { ids: [d] });
    expect(brief((await groups(`?${tz}&severity=warning`)).data)[0]).toEqual([d, 2, 1]);
    expect(brief((await groups(`?${tz}&severity=warning&status=new`)).data)).toEqual([[b, 1, 1], [a, 1, 1], [old, 1, 1]]);
    expect(brief((await groups(`?${tz}`, limited)).data).map((x) => x[0])).not.toContain(b);
  });

  it('маршрутын мэдэгдэл (дүрэмгүй) бүлэглэгдэхгүй; буруу параметр → 400, танигдаагүй бүс → байгууллагынх', async () => {
    const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const [a, b] = [await addAt(seen, `${day}T09:00:00`), await addAt(seen, `${day}T10:00:00`)];
    expect(brief((await groups('?timezone=Not/AZone')).data)).toEqual([[b, 2, 2]]);
    const made = await owner.query<{ id: string }>(
      `INSERT INTO routes (tenant_id, unit_id, service_date, start_at) VALUES ($1, $2, $3, now()) RETURNING id`,
      [t.tenant.id, seen.id, day],
    );
    const route = made.rows[0]?.id;
    await owner.query('UPDATE alerts SET rule_id = NULL, rule_version = NULL, route_id = $1', [route]);
    expect(brief((await groups()).data)).toEqual([[b, 1, 1], [a, 1, 1]]);
    await clean();
    await owner.query('DELETE FROM routes WHERE id = $1', [route]);
    for (const q of ['?timezone=%2B08:00', '?assignee=x', '?limit=0', '?after=xx']) {
      expect((await api.get(`${PATH}/groups${q}`, boss)).statusCode, q).toBe(400);
    }
  });
});

it('надад оноосон: шүүлтүүр, хүлээгдэж буй тоо', async () => {
  const admin = t.users.find((u) => u.id !== boss.id && u.id !== limited.id && u.email.startsWith('admin@'));
  const dispatcher = user('dispatcher');
  const giver = admin ?? dispatcher;
  const [a, b] = [await add(seen, 5), await add(seen, 4)];
  const assign = (id: string, who: typeof boss, to: string) =>
    api.put(`${PATH}/${id}/assignee`, who, { user_id: to });
  const mine = async () => ((await api.get(`${PATH}/count`, boss)).json() as { assigned: number }).assigned;
  expect(await mine()).toBe(0);
  expect((await assign(a, giver, boss.id)).statusCode).toBe(200);
  await assign(b, boss, boss.id); // өөртөө оноосон нь хүлээгдэж буйд орохгүй
  expect(await ids('?assignee=me')).toEqual([b, a]);
  expect(await ids('?assignee=me', giver)).toEqual([]);
  expect(await mine()).toBe(1);
  await api.post(`${PATH}/${a}/comments`, boss, { comment: 'Ярьсан' });
  expect(await mine()).toBe(0);
  expect(await ids('?assignee=me')).toEqual([b, a]);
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
    expect((await api.get(`${PATH}/count`, boss)).json()).toMatchObject({ count: 0 });
  });

  it('арга хэмжээний алхам: тэмдэглэх, болих, түүх; дүрмээс хассан ч хийсэн нь үлдэнэ', async () => {
    const steps = (list_: string[]) => owner.query('UPDATE alert_rules SET steps = $2 WHERE id = $1', [rule, list_]);
    await steps(['Залгах', 'Бичих']);
    try {
      const a = await add(hidden, 5);
      expect((await get(a)).steps).toEqual([{ text: 'Залгах', done: null }, { text: 'Бичих', done: null }]);
      const put = (step: string, done: boolean) => api.put(`${PATH}/${a}/steps`, boss, { step, done });
      const r = await put('Залгах', true);
      expect(r.statusCode, JSON.stringify(r.json())).toBe(200);
      expect((r.json() as Detail).steps[0]?.done?.user.id).toBe(boss.id);
      await put('Залгах', true); // аль хэдийн — түүхэнд дахин орохгүй
      await put('Бичих', false);
      await put('Бичих', true);
      const back = (await put('Бичих', false)).json() as Detail;
      expect(back.steps.map((s) => s.done !== null)).toEqual([true, false]);
      expect(back.actions.map((x) => [x.type, x.comment, x.step_done])).toEqual([
        ['commented', 'Залгах', true],
        ['commented', 'Бичих', true],
        ['commented', 'Бичих', false],
      ]);
      expect((await put('Өөр', true)).statusCode).toBe(422);
      expect((await put('', true)).statusCode).toBe(400);
      await api.post(`${PATH}/${a}/comments`, boss, { comment: 'Бичих' }); // энгийн тайлбар алхам тэмдэглэхгүй
      await steps(['Бичих']);
      const after = await get(a);
      expect(after.steps.map((s) => [s.text, s.done !== null])).toEqual([['Бичих', false], ['Залгах', true]]);
      expect(after.actions.at(-1)?.step_done).toBeNull();
    } finally {
      await steps([]);
    }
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
      () => api.put(`${PATH}/${id}/steps`, limited, { step: 'x', done: true }),
      () => api.get(`${PATH}/${id}/assignees`, limited),
    ];
    for (const f of calls(a)) expect((await f()).statusCode).toBe(403);

    const before = await owner.query<{ role_id: string }>('SELECT role_id FROM users WHERE id = $1', [limited.id]);
    await setRole(boss.id, limited.id);
    try {
      const codes: number[] = [];
      for (const f of calls(b)) codes.push((await f()).statusCode);
      expect(codes).toEqual([200, 404, 404, 404, 404]);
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
