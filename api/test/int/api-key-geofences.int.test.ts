// `geofences:write` эрхтэй API түлхүүр (docs/16, M09): гадны систем геозоноо өөрөө үүсгэж, засаж, устгана.
import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import type { GeofenceView } from '../../src/geofences/geofences.controller';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp, type TestResponse } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [t, foreign] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const ownerOf = (s: TenantSeed) => {
  const u = s.users.find((x) => x.email.startsWith('owner@'));
  if (!u) throw new Error('owner');
  return u;
};
const boss = ownerOf(t);
const SITE = { name: 'Талбай 7', kind: 'circle', geometry: { type: 'Point', coordinates: [106.9, 47.9] }, radius_m: 150 };

let api: TestApp;
let owner: Pool;
let keyId: string;
let h: { 'x-api-key': string };
const make = async (body: object) => {
  const r = await api.post('/v1/api-keys', boss, body);
  expect(r.statusCode, r.rawPayload.toString()).toBe(201);
  return r.json() as { api_key: { id: string }; key: string };
};
const post = (body: object, path = '/v1/geofences') => api.post(path, undefined, body, h);
const code = (r: TestResponse) => (r.json() as { code?: string }).code;

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
  const made = await make({ name: 'geo', scopes: ['geofences:read', 'geofences:write'] });
  keyId = made.api_key.id;
  h = { 'x-api-key': made.key };
}, 300_000);
afterAll(async () => {
  await owner.query('DELETE FROM alert_rule_versions');
  await owner.query('DELETE FROM alert_rules');
  await owner.query(`DELETE FROM geofences WHERE external_id LIKE 'erp-%'`);
  await owner.query('DELETE FROM api_keys');
  await api.close();
  await owner.end();
});

it('үүсгэх → код, бүлгээр олох → засах → устгах; түүхэнд түлхүүрийн нэрээр үлдэнэ', async () => {
  const group = await api.post('/v1/geofence-groups', boss, { name: 'erp бүлэг' });
  const g = group.json() as { id: string };
  try {
    const listed = (await api.get('/v1/geofence-groups', undefined, h)).json() as { data: { id: string }[] };
    expect(listed.data.map((x) => x.id)).toContain(g.id);

    const made = await post({ ...SITE, external_id: 'erp-7', groups: [g.id] });
    expect(made.statusCode, made.rawPayload.toString()).toBe(201);
    const { id } = made.json() as GeofenceView;
    expect(made.headers['location']).toBe(`/v1/geofences/${id}`);
    const found = (await api.get('/v1/geofences?external_id=erp-7', undefined, h)).json() as { data: GeofenceView[] };
    expect(found.data).toMatchObject([{ id, radius_m: 150, groups: [g.id] }]);
    // Хүн ижил геозоныг харна.
    expect((await api.get(`/v1/geofences/${id}`, boss)).json()).toEqual(found.data[0]);

    const edited = await api.patch(`/v1/geofences/${id}`, undefined, { radius_m: 300 }, h);
    expect(edited.json()).toMatchObject({ id, name: 'Талбай 7', radius_m: 300 });
    // Биегүй хүсэлтэд JSON толгой тавьдаг програмууд ч устгаж чадна.
    const json = { ...h, 'content-type': 'application/json' };
    expect((await api.delete(`/v1/geofences/${id}`, undefined, json)).statusCode).toBe(204);
    expect((await api.get(`/v1/geofences/${id}`, undefined, h)).statusCode).toBe(404);

    const { rows } = await owner.query(
      `SELECT action, actor_kind, actor_id::text, actor_name FROM audit_log WHERE tenant_id = $1 AND object_type = 'geofence' AND object_id = $2 ORDER BY id`,
      [t.tenant.id, id],
    );
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const r of rows) expect(r).toMatchObject({ actor_kind: 'api_key', actor_id: keyId, actor_name: 'geo' });
  } finally {
    await api.delete(`/v1/geofence-groups/${g.id}`, boss);
  }
});

it('external_id заавал: дахин илгээхэд давхар геозон үүсэхгүй. Хүнд заавал биш', async () => {
  expect((await post(SITE)).statusCode).toBe(400);
  expect((await post({ ...SITE, external_id: null })).statusCode).toBe(400);
  expect((await post({ ...SITE, external_id: 'erp-8' })).statusCode).toBe(201);
  expect((await post({ ...SITE, external_id: 'erp-8' })).statusCode).toBe(409);

  const items = [{ ...SITE, external_id: 'erp-9' }, SITE];
  const bad = await post({ items }, '/v1/geofences/batch');
  expect(bad.statusCode).toBe(422);
  expect(bad.json()).toMatchObject({ errors: [{ index: 1, field: 'external_id' }] });
  const one = { items: items.slice(0, 1) };
  expect((await post(one, '/v1/geofences/batch')).statusCode).toBe(201);
  expect((await post(one, '/v1/geofences/batch')).statusCode).toBe(422);

  const byHand = await api.post('/v1/geofences', boss, SITE);
  expect(byHand.statusCode).toBe(201);
  expect((await api.delete(`/v1/geofences/${(byHand.json() as GeofenceView).id}`, boss)).statusCode).toBe(204);
});

it('дүрэмд ашиглагдаж буй геозоныг устгахгүй (409); өөр байгууллагынх 404', async () => {
  const id = ((await post({ ...SITE, external_id: 'erp-10' })).json() as GeofenceView).id;
  const rule = await api.post('/v1/alert-rules', boss, {
    name: 'erp', severity: 'warning', match: 'all', conditions: [{ type: 'geofence', state: 'inside', geofence_ids: [id] }],
    scope: { all: true }, schedule: null, min_duration_s: 0, cooldown_s: 0,
  });
  expect(rule.statusCode, rule.rawPayload.toString()).toBe(201);
  expect((await api.delete(`/v1/geofences/${id}`, undefined, h)).statusCode).toBe(409);

  const theirs = `/v1/geofences/${foreign.geofences[0]?.id ?? ''}`;
  expect((await api.patch(theirs, undefined, { name: 'x' }, h)).statusCode).toBe(404);
  expect((await api.delete(theirs, undefined, h)).statusCode).toBe(404);
  expect((await api.get(theirs, ownerOf(foreign))).statusCode).toBe(200);
});

it('зөвхөн бичих түлхүүр уншихгүй; бүлэг, цэг өөрчлөхгүй', async () => {
  const w = { 'x-api-key': (await make({ name: 'geo w', scopes: ['geofences:write'] })).key };
  const read = await api.get('/v1/geofences', undefined, w);
  expect([read.statusCode, code(read)]).toEqual([403, 'api_key_scope']);
  for (const path of ['/v1/geofence-groups', '/v1/places']) {
    const r = await api.post(path, undefined, {}, w);
    expect([r.statusCode, code(r)], path).toEqual([403, 'api_key_not_supported']);
  }
});

it('геозон засах эрхгүй хүн ийм түлхүүр үүсгэхгүй', async () => {
  const { rows } = await owner.query<{ role_id: string }>('SELECT role_id FROM users WHERE id = $1', [boss.id]);
  const args = [t.tenant.id, rows[0]?.role_id ?? ''];
  await owner.query(`DELETE FROM role_permissions WHERE tenant_id = $1 AND role_id = $2 AND permission = 'geofences.edit'`, args);
  try {
    expect((await api.post('/v1/api-keys', boss, { name: 'x', scopes: ['geofences:write'] })).statusCode).toBe(403);
    expect((await api.post('/v1/api-keys', boss, { name: 'geo r', scopes: ['geofences:read'] })).statusCode).toBe(201);
  } finally {
    await owner.query(`INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES ($1, $2, 'geofences.edit')`, args);
  }
});
