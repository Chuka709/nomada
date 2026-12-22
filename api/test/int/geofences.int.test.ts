// /v1/geofences (M01): CRUD, эрх, хэлбэр/геометрийн шалгалт, merge-patch, GeoJSON хариу, keyset хуудаслалт.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { MAX_GEOFENCES } from '../../src/geofences/geofences.controller';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;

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
  kind: string;
  geometry: { type: string; coordinates: unknown };
  radius_m: number | null;
  width_m: number | null;
  color: string | null;
  external_id: string | null;
  description: string | null;
}
const SQUARE = [
  [106.9, 47.9],
  [106.92, 47.9],
  [106.92, 47.91],
  [106.9, 47.91],
  [106.9, 47.9],
];
const polygon = { name: 'int талбай', kind: 'polygon', geometry: { type: 'Polygon', coordinates: [SQUARE] } };
const circle = { name: 'int тойрог', kind: 'circle', geometry: { type: 'Point', coordinates: [106.9, 47.9] }, radius_m: 250 };
const LINE = {
  type: 'LineString',
  coordinates: [
    [106.9, 47.9],
    [106.8, 48.1],
  ],
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
}, 300_000);

afterAll(async () => {
  await owner.query(`DELETE FROM geofences WHERE name LIKE 'int %'`);
  await api.close();
  await owner.end();
});

describe('/v1/geofences', () => {
  it('үүсгэх → унших → засах → устгах (олон өнцөгт)', async () => {
    const o = user('owner');
    const res = await api.post('/v1/geofences', o, { ...polygon, color: '#1c56c4', external_id: 'int-1', description: 'x' });
    expect(res.statusCode).toBe(201);
    const g = res.json() as G;
    expect(res.headers.location).toBe(`/v1/geofences/${g.id}`);
    expect(g).toMatchObject({ kind: 'polygon', radius_m: null, width_m: null, color: '#1c56c4', external_id: 'int-1' });
    expect(g.geometry).toEqual(polygon.geometry);

    const path = `/v1/geofences/${g.id}`;
    expect((await api.get(path, o)).json()).toEqual(g);

    const p = await api.patch(path, o, { name: 'int шинэ', color: null });
    expect(p.statusCode).toBe(200);
    expect(p.json()).toMatchObject({ name: 'int шинэ', color: null, description: 'x', external_id: 'int-1', geometry: g.geometry });

    // Гэрээний merge-patch төрөл ба GeoJSON Feature хариу.
    const mp = await api.patch(path, o, JSON.stringify({ description: null }), { 'content-type': 'application/merge-patch+json' });
    expect(mp.json()).toMatchObject({ name: 'int шинэ', description: null });
    const f = await api.get(path, o, { accept: 'application/geo+json' });
    expect(f.headers['content-type']).toContain('application/geo+json');
    expect(f.json()).toMatchObject({ type: 'Feature', id: g.id, geometry: g.geometry, properties: { name: 'int шинэ' } });

    expect((await api.post('/v1/geofences', o, { ...circle, external_id: 'int-1' })).statusCode).toBe(409);
    expect((await api.delete(path, o)).statusCode).toBe(204);
    expect((await api.get(path, o)).statusCode).toBe(404);
    expect((await api.delete(path, o)).statusCode).toBe(404);
  });

  it('тойрог, зам: хэмжээ засагдана; хэлбэр солих боломжгүй', async () => {
    const o = user('dispatcher');
    const c = (await api.post('/v1/geofences', o, circle)).json() as G;
    expect(c).toMatchObject({ kind: 'circle', radius_m: 250 });
    const path = `/v1/geofences/${c.id}`;
    expect((await api.patch(path, o, { radius_m: 400 })).json()).toMatchObject({ radius_m: 400 });
    expect((await api.patch(path, o, { width_m: 50 })).statusCode).toBe(400);
    expect((await api.patch(path, o, { geometry: LINE })).statusCode).toBe(400);
    expect((await api.patch(path, o, { kind: 'polygon' })).statusCode).toBe(400);
    expect((await api.patch(path, o, {})).statusCode).toBe(400);

    const w = await api.post('/v1/geofences', o, { name: 'int зам', kind: 'corridor', geometry: LINE, width_m: 60 });
    expect(w.json()).toMatchObject({ kind: 'corridor', width_m: 60, geometry: LINE });
  });

  it('буруу өгөгдөл → 400, өөрөө огтлолцсон хүрээ → 422', async () => {
    const o = user('owner');
    const bad = async (b: unknown) => (await api.post('/v1/geofences', o, b)).statusCode;
    expect(await bad({ ...circle, radius_m: undefined })).toBe(400);
    expect(await bad({ ...circle, radius_m: 100_001 })).toBe(400);
    expect(await bad({ ...polygon, radius_m: 5 })).toBe(400);
    expect(await bad({ ...polygon, color: 'red' })).toBe(400);
    expect(await bad({ ...polygon, name: ' ' })).toBe(400);
    expect(await bad({ ...polygon, geometry: circle.geometry })).toBe(400);
    expect(await bad({ ...polygon, geometry: { type: 'Polygon', coordinates: [SQUARE.slice(0, 4)] } })).toBe(400);
    expect(await bad({ ...circle, geometry: { type: 'Point', coordinates: [47.9, 106.9] } })).toBe(400);
    const many = Array.from({ length: 1001 }, (_, i) => [100 + i / 1000, 47]);
    expect(await bad({ name: 'int x', kind: 'corridor', width_m: 5, geometry: { type: 'LineString', coordinates: many } })).toBe(400);
    const bow = [SQUARE[0], SQUARE[2], SQUARE[1], SQUARE[3], SQUARE[0]];
    expect(await bad({ ...polygon, geometry: { type: 'Polygon', coordinates: [bow] } })).toBe(422);
    const g = (await api.post('/v1/geofences', o, polygon)).json() as G;
    const res = await api.patch(`/v1/geofences/${g.id}`, o, { geometry: { type: 'Polygon', coordinates: [bow] } });
    expect(res.statusCode).toBe(422);
    expect((await api.get('/v1/geofences/xx', o)).statusCode).toBe(400);
  });

  it('эрх: харах эрхтэй хэрэглэгч уншина, өөрчлөхгүй; токенгүй → 401', async () => {
    const v = user('viewer');
    const [first] = t.geofences;
    if (!first) throw new Error('seed');
    const path = `/v1/geofences/${first.id}`;
    expect((await api.get(path, v)).statusCode).toBe(200);
    expect((await api.get('/v1/geofences', v)).statusCode).toBe(200);
    expect((await api.post('/v1/geofences', v, circle)).statusCode).toBe(403);
    expect((await api.patch(path, v, { name: 'x' })).statusCode).toBe(403);
    expect((await api.delete(path, v)).statusCode).toBe(403);
    expect((await api.get('/v1/geofences')).statusCode).toBe(401);
  });

  it('жагсаалт: хуудаслалт давхардалгүй, external_id шүүлтүүр, буруу cursor → 400', async () => {
    const o = user('owner');
    const all = (await api.get('/v1/geofences?limit=1000', o)).json() as { data: G[]; next_cursor: string | null };
    expect(all.next_cursor).toBeNull();
    expect(all.data.length).toBeGreaterThanOrEqual(t.geofences.length);
    const seen: string[] = [];
    let after: string | null = null;
    do {
      const url: string = `/v1/geofences?limit=2${after ? `&after=${after}` : ''}`;
      const page = (await api.get(url, o)).json() as { data: G[]; next_cursor: string | null };
      seen.push(...page.data.map((g) => g.id));
      after = page.next_cursor;
    } while (after);
    expect(seen).toEqual(all.data.map((g) => g.id));
    const one = (await api.get('/v1/geofences?external_id=seed-geo-depot', o)).json() as { data: G[] };
    expect(one.data.map((g) => g.external_id)).toEqual(['seed-geo-depot']);
    expect((await api.get('/v1/geofences?after=xx', o)).statusCode).toBe(400);
  });

  it(`${String(MAX_GEOFENCES)} геозонтой: жагсаалт хуудаслагдана, дараагийнх → 409`, async () => {
    const o = user('owner');
    await owner.query(
      `INSERT INTO geofences (tenant_id, name, kind, geometry, radius_m)
       SELECT $1, 'int bulk ' || i, 'circle', ST_SetSRID(ST_MakePoint(100 + i / 1000.0, 47), 4326), 100
         FROM generate_series(1, $2 - (SELECT count(*)::int FROM geofences WHERE tenant_id = $1)) AS i`,
      [t.tenant.id, MAX_GEOFENCES],
    );
    expect((await api.post('/v1/geofences', o, circle)).statusCode).toBe(409);
    const page = (await api.get('/v1/geofences?limit=1000', o)).json() as { data: G[]; next_cursor: string | null };
    expect(page.data).toHaveLength(1000);
    expect(page.next_cursor).not.toBeNull();
    await owner.query(`DELETE FROM geofences WHERE name LIKE 'int bulk %'`);
  });
});
