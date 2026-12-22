// POST /v1/geofences/batch, /v1/places/batch (M01 импорт): бүгд эсвэл юу ч үгүй, мөрийн алдаа, хязгаар, эрх.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { MAX_BATCH } from '../../src/common/batch';
import { createPool } from '../../src/db/pool';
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
const square = (x: number) => ({
  type: 'Polygon',
  coordinates: [
    [
      [x, 47],
      [x + 0.01, 47],
      [x + 0.01, 47.01],
      [x, 47.01],
      [x, 47],
    ],
  ],
});
const bowtie = {
  type: 'Polygon',
  coordinates: [
    [
      [106, 47],
      [106.01, 47.01],
      [106.01, 47],
      [106, 47.01],
      [106, 47],
    ],
  ],
};
const geo = (n: number) => ({ name: `batch ${String(n)}`, kind: 'polygon', geometry: square(100 + n / 100) });
const place = (n: number) => ({ name: `batch ${String(n)}`, location: { lat: 47, lon: 100 + n / 100 } });
const count = async (table: 'geofences' | 'places'): Promise<number> => {
  const sql = {
    geofences: `SELECT count(*)::int AS n FROM geofences WHERE name LIKE 'batch %'`,
    places: `SELECT count(*)::int AS n FROM places WHERE name LIKE 'batch %'`,
  };
  return (await owner.query<{ n: number }>(sql[table])).rows[0]?.n ?? -1;
};
interface Err {
  code: string;
  errors: { index: number; field: string; message: string }[];
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
}, 300_000);

afterAll(async () => {
  await owner.query(`DELETE FROM geofences WHERE name LIKE 'batch %'`);
  await owner.query(`DELETE FROM places WHERE name LIKE 'batch %'`);
  await api.close();
  await owner.end();
});

describe('багцаар үүсгэх', () => {
  it('буруу мөр бүрийг дугаартай нь буцааж, юу ч бичихгүй', async () => {
    const o = user('dispatcher');
    // Хэлбэрийн алдаа (санд хүрэхгүй).
    const shape = await api.post('/v1/geofences/batch', o, {
      items: [geo(1), { ...geo(2), name: '' }, { ...geo(3), kind: 'circle' }, geo(4)],
    });
    expect(shape.statusCode).toBe(422);
    expect((shape.json() as Err).errors.map((e) => [e.index, e.field])).toEqual([
      [1, 'name'],
      [2, 'geometry'],
    ]);
    // Сангийн шалгалт: огтлолцсон хүрээ, бүртгэлтэй код.
    expect((await api.post('/v1/geofences', o, { ...geo(5), external_id: 'batch-x' })).statusCode).toBe(201);
    const db = await api.post('/v1/geofences/batch', o, {
      items: [{ ...geo(1), external_id: 'batch-x' }, geo(2), { ...geo(3), geometry: bowtie }],
    });
    expect(db.statusCode).toBe(422);
    expect((db.json() as Err).errors.map((e) => [e.index, e.field])).toEqual([
      [0, 'external_id'],
      [2, 'geometry'],
    ]);
    expect(await count('geofences')).toBe(1);

    const p = await api.post('/v1/places/batch', o, {
      items: [
        { ...place(1), external_id: 'batch-p' },
        { ...place(2), location: { lat: 106, lon: 47 } },
        { ...place(3), external_id: 'batch-p' },
      ],
    });
    expect(p.statusCode).toBe(422);
    expect((p.json() as Err).errors.map((e) => [e.index, e.field])).toEqual([
      [1, 'location'],
      [2, 'external_id'],
    ]);
    expect(await count('places')).toBe(0);
  });

  it(`${String(MAX_BATCH)} мөр: дарааллаараа үүснэ; түүнээс олон, хоосон → 400`, async () => {
    const o = user('owner');
    const n = Array.from({ length: MAX_BATCH }, (_, i) => i);
    const cases: [string, (i: number) => unknown][] = [
      ['/v1/geofences/batch', geo],
      ['/v1/places/batch', place],
    ];
    for (const [path, make] of cases) {
      const r = await api.post(path, o, { items: n.map(make) });
      expect(r.statusCode).toBe(201);
      const names = (r.json() as { data: { name: string }[] }).data.map((x) => x.name);
      expect(names).toEqual(n.map((i) => `batch ${String(i)}`));
      expect((await api.post(path, o, { items: [...n, 0].map(make) })).statusCode).toBe(400);
      expect((await api.post(path, o, { items: [] })).statusCode).toBe(400);
      expect((await api.post(path, user('viewer'), { items: [make(1)] })).statusCode).toBe(403);
      expect((await api.post(path, undefined, { items: [make(1)] })).statusCode).toBe(401);
    }
  });

  it('байгууллагын хязгаар давбал 409, юу ч бичихгүй', async () => {
    await owner.query(
      `INSERT INTO places (tenant_id, name, location)
       SELECT $1, 'batch fill', ST_SetSRID(ST_MakePoint(100, 47), 4326)
         FROM generate_series(1, 9999 - (SELECT count(*)::int FROM places WHERE tenant_id = $1))`,
      [t.tenant.id],
    );
    const before = await count('places');
    const o = user('owner');
    expect((await api.post('/v1/places/batch', o, { items: [place(1), place(2)] })).statusCode).toBe(409);
    expect(await count('places')).toBe(before);
    expect((await api.post('/v1/places/batch', o, { items: [place(1)] })).statusCode).toBe(201);
  });
});
