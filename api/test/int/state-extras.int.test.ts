// Төлөвийн `driver_id`, `address` ба `drivers:read` эрхтэй API түлхүүр (M04, M09, docs/16).
import Redis from 'iovalkey';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { MAX_ADDRESS_UNITS } from '../../src/state/state-extras';
import { stateKey } from '../../src/state/state-store';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [t, foreign] = buildSeed().filter((s) => s.groups.length > 2) as [TenantSeed, TenantSeed];
const user = (s: TenantSeed, login: string) => {
  const u = s.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user(t, 'owner');
const viewer = user(t, 'viewer');
const AREA = 'int аймаг, int сум, 2-р баг';

let api: TestApp;
let owner: Pool;
let valkey: Redis;
/** seen — viewer-т харагдана, жолоочтой, хаягтай; abroad — хаяггүй газар; far — viewer-т харагдахгүй, жолоочтой. */
let seen: string;
let abroad: string;
let far: string;
let group: string;
const drivers = { seen: '', far: '', free: '' };

interface State {
  unit_id: string;
  address?: string | null;
  driver_id?: string | null;
}
const key = async (scopes: string[], group_ids?: string[]) => {
  const r = await api.post('/v1/api-keys', boss, { name: scopes.join() + String(group_ids?.length ?? 0), scopes, ...(group_ids && { group_ids }) });
  expect(r.statusCode, r.rawPayload.toString()).toBe(201);
  return { 'x-api-key': (r.json() as { key: string }).key };
};
const read = async (url: string, who?: typeof boss, h?: Record<string, string>) => {
  const r = await api.get(url, who, h);
  expect(r.statusCode, `${url} ${r.rawPayload.toString()}`).toBe(200);
  return r.json();
};
const page = async (query: string, who?: typeof boss, h?: Record<string, string>) =>
  new Map(((await read(`/v1/states?${query}`, who, h)) as { data: State[] }).data.map((s) => [s.unit_id, s]));

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  valkey = new Redis(inject('valkeyUrl'));
  api = await startApp();
  await owner.query('DELETE FROM drivers WHERE tenant_id = $1', [t.tenant.id]);
  await owner.query(`INSERT INTO app.geo_areas VALUES (1, $1, ST_MakeEnvelope(95, 44, 95.2, 44.2, 4326))`, [AREA]);
  group = viewer.groupIds[0] ?? '';
  const visible = new Set((await page('limit=1000', viewer)).keys());
  const ids = t.units.filter((u) => u.status === 'active').map((u) => u.id);
  [seen, abroad] = ids.filter((id) => visible.has(id)) as [string, string];
  far = ids.find((id) => !visible.has(id)) ?? '';
  const now = Date.now();
  for (const [id, lat, lon] of [[seen, 44.1, 95.1], [abroad, 39.9, 116.4]] as const) {
    const at = new Date(now - 4 * 86_400_000).toISOString();
    await valkey.hset(stateKey(t.tenant.id, id), { pos: JSON.stringify({ lat, lon, device_time: at, server_time: at }), seen_ms: String(Date.parse(at)) });
    await owner.query(`UPDATE devices SET installed_at = now() - interval '9 days' WHERE unit_id = $1 AND removed_at IS NULL`, [id]);
  }
  for (const [k, unit] of [['seen', seen], ['far', far], ['free', null]] as const) {
    const d = await api.post('/v1/drivers', boss, { name: `int ${k}`, phone: '99110000' });
    drivers[k] = (d.json() as { id: string }).id;
    if (unit) expect((await api.post('/v1/driver-assignments', boss, { driver_id: drivers[k], unit_id: unit })).statusCode).toBe(201);
  }
}, 300_000);
afterAll(async () => {
  await valkey.del(stateKey(t.tenant.id, seen), stateKey(t.tenant.id, abroad));
  await valkey.quit();
  await owner.query('DELETE FROM drivers WHERE tenant_id = $1', [t.tenant.id]);
  await owner.query(`DELETE FROM app.geo_areas WHERE label = $1`, [AREA]);
  await owner.query('DELETE FROM api_keys');
  await api.close();
  await owner.end();
});

describe('driver_id', () => {
  it('жолоочтой, жолоочгүй машин; дуусгасны дараа null', async () => {
    const all = await page('limit=1000', boss);
    expect([all.get(seen)?.driver_id, all.get(far)?.driver_id, all.get(abroad)?.driver_id]).toEqual([drivers.seen, drivers.far, null]);
    expect(await read(`/v1/units/${seen}/state`, boss)).toMatchObject({ driver_id: drivers.seen });
    expect(((await read('/v1/states/inactive?inactive_days=2&limit=1000', boss)) as { data: State[] }).data.find((s) => s.unit_id === seen)).toMatchObject({
      driver_id: drivers.seen,
    });
  });

  it('жолоочийг харах эрхгүй хүн, эрхгүй түлхүүрт талбар огт гарахгүй', async () => {
    const h = await key(['states:read']);
    for (const s of [(await page('limit=1000', viewer)).get(seen), (await page('limit=1000', undefined, h)).get(seen)]) {
      expect(s).toBeDefined();
      expect(s).not.toHaveProperty('driver_id');
    }
    expect(await read(`/v1/units/${seen}/state`, undefined, h)).not.toHaveProperty('driver_id');
    expect((await api.get('/v1/drivers', undefined, h)).statusCode).toBe(403);
  });
});

describe('address', () => {
  it('зөвхөн асуухад: хаягтай, хаяг олдоогүй, байршилгүй', async () => {
    expect((await page('limit=1000', viewer)).get(seen)).not.toHaveProperty('address');
    const rows = new Map<string, State>();
    let after = '';
    for (;;) {
      const r = (await read(`/v1/states?address=true&limit=${String(MAX_ADDRESS_UNITS)}${after}`, boss)) as { data: State[]; next_cursor: string | null };
      for (const s of r.data) rows.set(s.unit_id, s);
      if (r.next_cursor === null) break;
      after = `&after=${r.next_cursor}`;
    }
    expect([rows.get(seen)?.address, rows.get(abroad)?.address, rows.get(far)?.address]).toEqual([AREA, null, null]);
    expect(await read(`/v1/units/${seen}/state?address=true`, viewer)).toMatchObject({ address: AREA });
    const quiet = (await read('/v1/states/inactive?inactive_days=2&address=true&limit=200', viewer)) as { data: State[] };
    expect(quiet.data.find((s) => s.unit_id === seen)).toMatchObject({ address: AREA });
  });

  it('том хуудас, буруу утга 400', async () => {
    for (const q of [`states?address=true&limit=${String(MAX_ADDRESS_UNITS + 1)}`, `states/inactive?address=true&limit=1000`, 'states?address=1', `units/${seen}/state?address=x`]) {
      expect((await api.get(`/v1/${q}`, boss)).statusCode, q).toBe(400);
    }
  });
});

describe('drivers:read түлхүүр', () => {
  const ids = async (h: Record<string, string>) => ((await read('/v1/drivers', undefined, h)) as { data: { id: string }[] }).data.map((d) => d.id).sort();

  it('бүх машины түлхүүр бүх жолоочийг, машинд оноогоогүйг ч харна; төлөвт driver_id', async () => {
    const h = await key(['states:read', 'drivers:read']);
    expect(await ids(h)).toEqual(Object.values(drivers).sort());
    expect((await page('limit=1000', undefined, h)).get(seen)?.driver_id).toBe(drivers.seen);
    expect(await read(`/v1/drivers/${drivers.free}`, undefined, h)).toMatchObject({ name: 'int free', phone: '99110000' });
    expect((await api.post('/v1/drivers', undefined, { name: 'x' }, h)).statusCode).toBe(403);
    expect((await api.get(`/v1/drivers/${drivers.seen}/photo`, undefined, h)).statusCode).toBe(403);
  });

  it('бүлгээр хязгаарласан түлхүүр: харагдах машины жолооч л; бусад нь 404', async () => {
    const h = await key(['states:read', 'drivers:read'], [group]);
    expect(await ids(h)).toEqual([drivers.seen]);
    expect((await api.get(`/v1/drivers/${drivers.far}`, undefined, h)).statusCode).toBe(404);
  });

  it('өөр байгууллагын түлхүүр 404', async () => {
    const r = await api.post('/v1/api-keys', user(foreign, 'owner'), { name: 'f', scopes: ['drivers:read'] });
    const h = { 'x-api-key': (r.json() as { key: string }).key };
    expect((await api.get(`/v1/drivers/${drivers.seen}`, undefined, h)).statusCode).toBe(404);
    expect(await ids(h)).not.toContain(drivers.seen);
  });

  it('drivers.view эрхгүй хүн ийм түлхүүр үүсгэхгүй', async () => {
    const { rows } = await owner.query<{ role_id: string }>('SELECT role_id FROM users WHERE id = $1', [boss.id]);
    const args = [t.tenant.id, rows[0]?.role_id ?? ''];
    await owner.query(`DELETE FROM role_permissions WHERE tenant_id = $1 AND role_id = $2 AND permission = 'drivers.view'`, args);
    try {
      expect((await api.post('/v1/api-keys', boss, { name: 'x', scopes: ['drivers:read'] })).statusCode).toBe(403);
    } finally {
      await owner.query(`INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES ($1, $2, 'drivers.view')`, args);
    }
  });
});
