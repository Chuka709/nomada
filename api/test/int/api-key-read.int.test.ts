// API түлхүүрийн унших эрхүүд (docs/16, M09): машин, байршил, зам, анхааруулга, геозон. Бүлгээр хязгаарласан түлхүүр
// яг тэр бүлгийн эрхтэй хүнтэй ижлийг харна: нээлттэй endpoint бүр CASES-д бүртгэлтэй байх ёстой.
import { setTimeout as sleep } from 'node:timers/promises';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { API_KEY_SCOPES } from '../../src/auth/api-key';
import { HEAVY_KEY_LIMIT, RATE_WINDOW_S } from '../../src/auth/rate-limiter';
import { createPool } from '../../src/db/pool';
import { buildSeed, type SeedUnit, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp, type TestResponse } from './helpers/app';
import { declaredRoutes } from './helpers/routes';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
// api-keys.int.test.ts-ээс өөр байгууллага: түлхүүрийн хурдны хязгаар байгууллагаар нийлдэг.
const t = buildSeed().find((s) => s.groups.length > 3) as TenantSeed;
const foreign = buildSeed().find((s) => s.tenant.id !== t.tenant.id) as TenantSeed;
const NIL = '00000000-0000-4000-8000-000000000000';
const READ = API_KEY_SCOPES.filter((s) => s.endsWith(':read') && s !== 'orders:read' && s !== 'drivers:read'); // жолооч: state-extras.int.test.ts
const user = (login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user('owner');
/** Үндсэн бүлэг, түүний дэд бүлгүүдийг харна. */
const viewer = user('viewer');

interface Ids {
  unit: string;
  group: string;
  alert: string;
  geofence: string;
}
const range = () =>
  `from=${encodeURIComponent(new Date(Date.now() - 3_600_000).toISOString())}&to=${encodeURIComponent(new Date().toISOString())}`;
/** `hidden: false` — байгууллагын хэмжээний өгөгдөл: бүлгээр хязгаарлагддаггүй. `everywhere` — хаяг нь нөөцгүй, 404 байхгүй. */
const CASES: Record<string, { url: (i: Ids) => string; list?: true; hidden?: false; everywhere?: true }> = {
  'GET /v1/units': { url: () => '/v1/units?limit=1000', list: true },
  'GET /v1/units/:unit_id': { url: (i) => `/v1/units/${i.unit}` },
  'GET /v1/groups': { url: () => '/v1/groups?limit=1000', list: true },
  'GET /v1/groups/:group_id': { url: (i) => `/v1/groups/${i.group}` },
  'GET /v1/groups/:group_id/units': { url: (i) => `/v1/groups/${i.group}/units?limit=1000` },
  'GET /v1/states': { url: () => '/v1/states?limit=1000', list: true },
  'GET /v1/states/inactive': { url: () => '/v1/states/inactive?limit=1000&inactive_days=1', list: true },
  'GET /v1/units/:unit_id/state': { url: (i) => `/v1/units/${i.unit}/state` },
  'GET /v1/units/:unit_id/track': { url: (i) => `/v1/units/${i.unit}/track?${range()}` },
  'GET /v1/units/:unit_id/trips': { url: (i) => `/v1/units/${i.unit}/trips?${range()}` },
  // Мөр нь аялал: машинаар шүүгддэгийг trips.int.test.ts шалгана.
  'GET /v1/trips': { url: () => `/v1/trips?${range()}`, hidden: false, everywhere: true },
  'GET /v1/alerts': { url: () => '/v1/alerts', list: true },
  'GET /v1/alerts/:alert_id': { url: (i) => `/v1/alerts/${i.alert}` },
  'GET /v1/geofences': { url: () => '/v1/geofences?limit=1000', list: true, hidden: false },
  'GET /v1/geofences/:geofence_id': { url: (i) => `/v1/geofences/${i.geofence}`, hidden: false },
  'GET /v1/geofence-groups': { url: () => '/v1/geofence-groups', list: true, hidden: false },
};

let api: TestApp;
let owner: Pool;
let n = 0;
let seen: Ids;
let hidden: Ids;
let theirs: Ids;

const make = async (body: object): Promise<string> => {
  n += 1;
  const r = await api.post('/v1/api-keys', boss, { name: `read ${String(n)}`, ...body });
  expect(r.statusCode, r.rawPayload.toString()).toBe(201);
  return (r.json() as { key: string }).key;
};
/** Хурдны хязгаарт тулбал цонх солигдохыг хүлээнэ: энд эрхийг шалгаж байна. */
const get = async (url: string, key: string): Promise<TestResponse> => {
  for (;;) {
    const r = await api.get(url, undefined, { 'x-api-key': key });
    if (r.statusCode !== 429) return r;
    await new Promise((resolve) => setTimeout(resolve, Number(r.headers['retry-after']) * 1000 + 50));
  }
};
const code = (r: TestResponse) => (r.json() as { code?: string }).code;
const idsOf = (r: TestResponse) =>
  (r.json() as { data: { id?: string; unit_id?: string }[] }).data.map((x) => x.id ?? x.unit_id).sort();

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
  const mine = new Set(idsOf(await api.get('/v1/units?limit=1000', viewer)));
  const groups = new Set(idsOf(await api.get('/v1/groups?limit=1000', viewer)));
  const alive = t.units.filter((u) => u.status === 'active');
  const [a, b] = [alive.find((u) => mine.has(u.id)), alive.find((u) => !mine.has(u.id))] as [SeedUnit, SeedUnit];
  const made = await api.post('/v1/alert-rules', boss, {
    name: 'int read', severity: 'warning', match: 'all', conditions: [{ type: 'speed', over_kmh: 80 }],
    scope: { all: true }, schedule: null, min_duration_s: 0, cooldown_s: 0,
  });
  expect(made.statusCode).toBe(201);
  const rule = (made.json() as { id: string }).id;
  const alert = async (unit: string, id: string) => {
    await owner.query(
      `INSERT INTO alerts (tenant_id, id, rule_id, rule_version, rule_name, severity, unit_id, started_at, fired_at, late)
       VALUES ($1, $2, $3, 1, 'int read', 'warning', $4, now(), now(), false)`,
      [t.tenant.id, id, rule, unit],
    );
    return id;
  };
  const geofence = t.geofences[0]?.id ?? '';
  const g = (inside: boolean) => t.groups.find((x) => groups.has(x.id) === inside)?.id ?? '';
  seen = { unit: a.id, group: g(true), alert: await alert(a.id, '0a1e0000-0000-4000-8000-00000000c001'), geofence };
  hidden = { unit: b.id, group: g(false), alert: await alert(b.id, '0a1e0000-0000-4000-8000-00000000c002'), geofence };
  theirs = { unit: foreign.units[0]?.id ?? '', group: foreign.groups[0]?.id ?? '', alert: NIL, geofence: foreign.geofences[0]?.id ?? '' };
  for (const i of [seen, hidden, theirs]) expect(Object.values(i).every((v) => v !== '')).toBe(true);
}, 300_000);
afterAll(async () => {
  await owner.query('DELETE FROM alerts');
  await owner.query('DELETE FROM alert_rule_versions');
  await owner.query('DELETE FROM alert_rules');
  await owner.query('DELETE FROM api_keys');
  await api.close();
  await owner.end();
});

const routes = declaredRoutes();

it('түлхүүрт нээлттэй унших endpoint бүр CASES-д бий', () => {
  const open = routes.filter((r) => r.keyScope !== null && (READ as string[]).includes(r.keyScope));
  expect(open.map((r) => `${r.method} ${r.path}`).sort()).toEqual(Object.keys(CASES).sort());
  expect(new Set(open.map((r) => r.keyScope))).toEqual(new Set(READ));
});

describe('бүлгээр хязгаарласан түлхүүр', () => {
  it('ижил бүлгийн эрхтэй хүнтэй ижлийг харна; бусад бүлэг, өөр байгууллагынх 404', async () => {
    const group_ids = t.groups.filter((g) => viewer.groupIds.includes(g.id)).map((g) => g.id);
    expect(group_ids.length).toBeGreaterThan(0);
    const key = await make({ scopes: READ, group_ids });
    for (const [route, c] of Object.entries(CASES)) {
      const [byKey, byUser] = [await get(c.url(seen), key), await api.get(c.url(seen), viewer)];
      expect([byKey.statusCode, byUser.statusCode], route).toEqual([200, 200]);
      if (c.list) {
        expect(idsOf(byKey), route).toEqual(idsOf(byUser));
        const all = await api.get(c.url(seen), boss);
        if (c.hidden !== false) expect(idsOf(all).length, route).toBeGreaterThan(idsOf(byKey).length);
        continue;
      }
      if (c.hidden !== false) expect((await get(c.url(hidden), key)).statusCode, route).toBe(404);
      if (!c.everywhere) expect((await get(c.url(theirs), key)).statusCode, route).toBe(404);
    }
    // Далд бүлгээр шүүхэд хоосон.
    expect(idsOf(await get(`/v1/states?group_id=${hidden.group}`, key))).toEqual(
      idsOf(await api.get(`/v1/states?group_id=${hidden.group}`, viewer)),
    );
  }, 60_000);

  it('бүх машины түлхүүр эзэнтэй ижлийг харна', async () => {
    const key = await make({ scopes: READ });
    for (const [route, c] of Object.entries(CASES)) {
      const r = await get(c.url(hidden), key);
      expect(r.statusCode, route).toBe(200);
      if (c.list) expect(idsOf(r), route).toEqual(idsOf(await api.get(c.url(hidden), boss)));
    }
  }, 60_000);
});

describe('scope', () => {
  it('нэг scope зөвхөн өөрийн endpoint-ийг нээнэ', async () => {
    for (const scope of READ) {
      const key = await make({ scopes: [scope] });
      for (const r of routes.filter((x) => x.method === 'GET' && x.keyScope !== null && CASES[`GET ${x.path}`])) {
        const res = await get(CASES[`GET ${r.path}`]?.url(seen) ?? '', key);
        if (r.keyScope === scope) expect(res.statusCode, `${scope} → ${r.path}`).toBe(200);
        else expect([res.statusCode, code(res)], `${scope} → ${r.path}`).toEqual([403, 'api_key_scope']);
      }
    }
  }, 60_000);

  it('бүх унших эрхтэй түлхүүрт бусад endpoint хаалттай', async () => {
    const key = await make({ scopes: [...API_KEY_SCOPES] });
    const closed = routes.filter((r) => r.keyScope === null && !r.open);
    expect(closed.length).toBeGreaterThan(80);
    for (const r of closed.filter((x) => x.method === 'GET')) {
      const res = await get(r.path.replaceAll(/:\w+/g, NIL), key);
      expect([res.statusCode, code(res)], r.path).toEqual([403, 'api_key_not_supported']);
    }
  }, 60_000);

  it('унших түлхүүр юу ч өөрчлөхгүй', async () => {
    const key = await make({ scopes: READ });
    const h = { 'x-api-key': key };
    for (const r of [
      await api.patch(`/v1/units/${seen.unit}`, undefined, { name: 'x' }, h),
      await api.post('/v1/alerts/acknowledge', undefined, { ids: [seen.alert] }, h),
      await api.post(`/v1/alerts/${seen.alert}/comments`, undefined, { comment: 'x' }, h),
      await api.post(`/v1/units/${seen.unit}/commands`, undefined, {}, h),
    ]) expect([r.statusCode, code(r)]).toEqual([403, 'api_key_not_supported']);
    for (const r of [
      await api.post('/v1/geofences', undefined, {}, h),
      await api.post('/v1/geofences/batch', undefined, { items: [] }, h),
      await api.patch(`/v1/geofences/${seen.geofence}`, undefined, { name: 'x' }, h),
      await api.delete(`/v1/geofences/${seen.geofence}`, undefined, h),
    ]) expect([r.statusCode, code(r)]).toEqual([403, 'api_key_scope']);
  });

  it('үүсгэгч өөрт байхгүй эрхийг өгөхгүй, солихгүй', async () => {
    const made = await api.post('/v1/api-keys', boss, { name: 'эрх', scopes: ['units:read', 'orders:read'] });
    const { api_key: k } = made.json() as { api_key: { id: string } };
    const { rows } = await owner.query<{ role_id: string }>('SELECT role_id FROM users WHERE id = $1', [boss.id]);
    const role = rows[0]?.role_id ?? '';
    const setPermission = (sql: string) => owner.query(sql, [t.tenant.id, role]);
    await setPermission(`DELETE FROM role_permissions WHERE tenant_id = $1 AND role_id = $2 AND permission = 'positions.view'`);
    try {
      expect((await api.post('/v1/api-keys', boss, { name: 'x', scopes: ['tracks:read'] })).statusCode).toBe(403);
      expect((await api.patch(`/v1/api-keys/${k.id}`, boss, { name: 'x' })).statusCode).toBe(403);
      expect((await api.post(`/v1/api-keys/${k.id}/rotate`, boss, {})).statusCode).toBe(403);
      // Өөрт байхгүй эрхийг хасаж болно.
      expect((await api.patch(`/v1/api-keys/${k.id}`, boss, { scopes: ['orders:read'] })).statusCode).toBe(200);
    } finally {
      await setPermission(`INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES ($1, $2, 'positions.view')`);
    }
  });
});

it('зам: тусдаа, бага хязгаар; бусад уншилтад нөлөөлөхгүй', async () => {
  const key = await make({ scopes: ['tracks:read', 'states:read'] });
  const h = { 'x-api-key': key };
  const url = `/v1/units/${seen.unit}/track?${range()}`;
  // Шинэ цонхноос: өмнөх тестүүдийн хүсэлт байгууллагын нийт хязгаарыг дүүргэсэн байж болно.
  await sleep(RATE_WINDOW_S * 1000 - (Date.now() % (RATE_WINDOW_S * 1000)));
  let last: TestResponse | undefined;
  // Цонх дундуур солигдож болно: нэг цонхонд заавал хэтэртэл.
  for (let i = 0; i < 2 * HEAVY_KEY_LIMIT + 2; i += 1) {
    last = await api.get(url, undefined, h);
    expect(last.headers['ratelimit-limit']).toBe(String(HEAVY_KEY_LIMIT));
    if (last.statusCode === 429) break;
  }
  expect(last?.statusCode).toBe(429);
  expect(Number(last?.headers['retry-after'])).toBeGreaterThan(0);
  expect((await api.get(`/v1/units/${seen.unit}/state`, undefined, h)).statusCode).toBe(200);
}, 60_000);
