// /v1/places (M01, POI): CRUD, эрх, шалгалт, хуудаслалт.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { MAX_PLACES } from '../../src/places/places.controller';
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
interface P {
  id: string;
  name: string;
  radius_m: number;
}
interface Page {
  data: P[];
  next_cursor: string | null;
}
const base = { name: 'int дэлгүүр', location: { lat: 47.9184, lon: 106.9177 } };

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
}, 300_000);

afterAll(async () => {
  await owner.query(`DELETE FROM places WHERE name LIKE 'int %'`);
  await api.close();
  await owner.end();
});

describe('/v1/places custom_fields', () => {
  it('тодорхойлолттой тулгана (POST, PATCH, batch); null арилгана; талбар устгахад утга арилна', async () => {
    const o = user('dispatcher');
    await owner.query('DELETE FROM place_field_defs WHERE tenant_id = $1', [t.tenant.id]);
    const defs = [
      { key: 'manager', label: 'Хариуцсан хүн', type: 'text' },
      { key: 'zone', label: 'Бүс', type: 'select', options: ['Хойд', 'Урд'] },
    ];
    for (const d of defs) expect((await api.post('/v1/place-fields', o, d)).statusCode).toBe(201);
    expect((await api.post('/v1/place-fields', user('viewer'), { ...defs[0], key: 'x' })).statusCode).toBe(403);
    expect((await api.get('/v1/place-fields', user('viewer'))).json()).toMatchObject({ data: defs });

    const made = await api.post('/v1/places', o, { ...base, custom_fields: { manager: ' Бат ', zone: 'Хойд' } });
    expect(made.statusCode).toBe(201);
    const p = made.json() as P & { custom_fields: unknown };
    expect(p.custom_fields).toEqual({ manager: 'Бат', zone: 'Хойд' });
    const path = `/v1/places/${p.id}`;
    expect((await api.patch(path, o, { name: 'int нэр' })).json()).toMatchObject({ custom_fields: p.custom_fields });
    const upd = await api.patch(path, o, { custom_fields: { zone: null } });
    expect((upd.json() as typeof p).custom_fields).toEqual({ manager: 'Бат' });

    for (const custom_fields of [{ nope: 'x' }, { zone: 'Баруун' }, { manager: 5 }]) {
      expect((await api.patch(path, o, { custom_fields })).statusCode, JSON.stringify(custom_fields)).toBe(400);
      expect((await api.post('/v1/places', o, { ...base, custom_fields })).statusCode).toBe(400);
    }
    const bad = await api.post('/v1/places/batch', o, {
      items: [
        { ...base, custom_fields: { zone: 'Урд' } },
        { ...base, custom_fields: { zone: 'Баруун' } },
      ],
    });
    expect(bad.statusCode).toBe(422);
    expect(bad.json()).toMatchObject({ errors: [{ index: 1, field: 'custom_fields' }] });

    expect((await api.delete('/v1/place-fields/manager', o)).statusCode).toBe(204);
    expect(((await api.get(path, o)).json() as typeof p).custom_fields).toEqual({});
    await owner.query('DELETE FROM place_field_defs WHERE tenant_id = $1', [t.tenant.id]);
  });
});

describe('/v1/places', () => {
  it('үүсгэх → унших → засах → устгах', async () => {
    const o = user('dispatcher');
    const res = await api.post('/v1/places', o, { ...base, external_id: 'int-1', phone: '7700-0000', address: 'БЗД' });
    expect(res.statusCode).toBe(201);
    const p = res.json() as P;
    expect(res.headers.location).toBe(`/v1/places/${p.id}`);
    expect(p).toMatchObject({ ...base, radius_m: 100, external_id: 'int-1', phone: '7700-0000', address: 'БЗД', color: null });
    const path = `/v1/places/${p.id}`;
    expect((await api.get(path, o)).json()).toEqual(p);

    const moved = { lat: 49.4867, lon: 105.9446 };
    const upd = await api.patch(path, o, { location: moved, radius_m: 250, phone: null });
    expect(upd.json()).toMatchObject({ location: moved, radius_m: 250, phone: null, address: 'БЗД', name: base.name });
    expect((await api.post('/v1/places', o, { ...base, external_id: 'int-1' })).statusCode).toBe(409);
    expect((await api.delete(path, o)).statusCode).toBe(204);
    expect((await api.get(path, o)).statusCode).toBe(404);
    expect((await api.patch(path, o, { name: 'x' })).statusCode).toBe(404);
    expect((await api.delete(path, o)).statusCode).toBe(404);
  });

  it('буруу өгөгдөл → 400', async () => {
    const o = user('owner');
    const bad = async (b: unknown) => (await api.post('/v1/places', o, b)).statusCode;
    expect(await bad({ name: 'x' })).toBe(400);
    expect(await bad({ ...base, location: { lat: 106.9, lon: 47.9 } })).toBe(400);
    expect(await bad({ ...base, location: { lat: '47', lon: 106 } })).toBe(400);
    expect(await bad({ ...base, radius_m: 0 })).toBe(400);
    expect(await bad({ ...base, name: ' ' })).toBe(400);
    expect(await bad({ ...base, color: 'red' })).toBe(400);
    expect(await bad({ ...base, extra: 1 })).toBe(400);
    const p = (await api.post('/v1/places', o, base)).json() as P;
    expect((await api.patch(`/v1/places/${p.id}`, o, {})).statusCode).toBe(400);
    expect((await api.patch(`/v1/places/${p.id}`, o, { name: null })).statusCode).toBe(400);
    expect((await api.get('/v1/places/xx', o)).statusCode).toBe(400);
    expect((await api.get('/v1/places?after=xx', o)).statusCode).toBe(400);
  });

  it('эрх: харах эрхтэй хэрэглэгч уншина, өөрчлөхгүй; токенгүй → 401', async () => {
    const p = (await api.post('/v1/places', user('owner'), base)).json() as P;
    const v = user('viewer');
    const path = `/v1/places/${p.id}`;
    expect((await api.get(path, v)).statusCode).toBe(200);
    expect((await api.post('/v1/places', v, base)).statusCode).toBe(403);
    expect((await api.patch(path, v, { name: 'x' })).statusCode).toBe(403);
    expect((await api.delete(path, v)).statusCode).toBe(403);
    expect((await api.get('/v1/places')).statusCode).toBe(401);
  });

  it(`хуудаслалт давхардалгүй; ${String(MAX_PLACES)} дээр дараагийнх → 409`, async () => {
    const o = user('owner');
    await owner.query(
      `INSERT INTO places (tenant_id, name, location)
       SELECT $1, 'int bulk ' || (i / 2), ST_SetSRID(ST_MakePoint(100 + i / 1000.0, 47), 4326)
         FROM generate_series(1, $2 - (SELECT count(*)::int FROM places WHERE tenant_id = $1)) AS i`,
      [t.tenant.id, MAX_PLACES],
    );
    expect((await api.post('/v1/places', o, base)).statusCode).toBe(409);
    const ids = new Set<string>();
    let after: string | null = null;
    do {
      const url: string = `/v1/places?limit=1000${after ? `&after=${after}` : ''}`;
      const page = (await api.get(url, o)).json() as Page;
      page.data.forEach((p) => ids.add(p.id));
      after = page.next_cursor;
    } while (after);
    expect(ids.size).toBe(MAX_PLACES);
    await owner.query(`DELETE FROM places WHERE name LIKE 'int bulk %'`);
  });
});
