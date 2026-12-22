// /v1/places/{place_id}/photos (M01): нэмэх, унших, устгах, хязгаар, эрх; объект санд юу үлдэх, сан унтарвал 503.
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { MAX_IMAGE_BYTES } from '../../src/common/image';
import { createPool } from '../../src/db/pool';
import { MAX_PHOTOS, photoKey } from '../../src/places/place-photos.controller';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small] = buildSeed() as [TenantSeed, ...TenantSeed[]];
const user = (login: string) => {
  const u = small.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);
const TYPE = { 'content-type': 'image/jpeg' };

let owner: Pool;
let api: TestApp;
let down: TestApp;
let s3: S3Client;

const newPlace = async (): Promise<string> => {
  const res = await api.post('/v1/places', user('owner'), { name: 'photo', location: { lat: 47.9, lon: 106.9 } });
  expect(res.statusCode).toBe(201);
  return (res.json() as { id: string }).id;
};
const add = async (place: string): Promise<string> => {
  const res = await api.post(`/v1/places/${place}/photos`, user('dispatcher'), JPEG, TYPE);
  expect(res.statusCode).toBe(201);
  return (res.json() as { id: string }).id;
};
const stored = async (place: string, photo: string): Promise<boolean> => {
  try {
    const Key = photoKey(small.tenant.id, place, photo);
    await s3.send(new GetObjectCommand({ Bucket: 'nomada-files', Key }));
    return true;
  } catch (err) {
    if (err instanceof Error && err.name === 'NoSuchKey') return false;
    throw err;
  }
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
  down = await startApp({ S3_ENDPOINT: 'http://127.0.0.1:1', S3_TIMEOUT_MS: '1000' });
  s3 = new S3Client({
    endpoint: inject('s3Url'),
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: 'nomada', secretAccessKey: 'nomada_s3_local' },
  });
}, 300_000);

afterAll(async () => {
  await owner.query(`DELETE FROM places WHERE name = 'photo'`);
  s3.destroy();
  await api.close();
  await down.close();
  await owner.end();
});

describe('/v1/places/{place_id}/photos', () => {
  it('нэмэх → жагсаах → файлыг унших → устгах (объект хамт)', async () => {
    const place = await newPlace();
    const base = `/v1/places/${place}/photos`;
    const photo = await add(place);
    const v = user('viewer');
    const list = (await api.get(base, v)).json();
    expect(list).toMatchObject({ data: [{ id: photo, content_type: 'image/jpeg', size_bytes: JPEG.length }] });

    const file = await api.get(`${base}/${photo}`, v);
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.equals(JPEG)).toBe(true);
    expect(file.headers).toMatchObject({
      'content-type': 'image/jpeg',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=3600',
    });
    expect((await api.delete(`${base}/${photo}`, v)).statusCode).toBe(403);
    expect((await api.post(base, v, JPEG, TYPE)).statusCode).toBe(403);
    expect((await api.delete(`${base}/${photo}`, user('dispatcher'))).statusCode).toBe(204);
    expect((await api.get(`${base}/${photo}`, v)).statusCode).toBe(404);
    expect(await stored(place, photo)).toBe(false);
  });

  it('цэг устгахад бүх зураг объект сангаас ч устана', async () => {
    const place = await newPlace();
    const photos = [await add(place), await add(place)];
    for (const x of photos) expect(await stored(place, x)).toBe(true);
    expect((await api.delete(`/v1/places/${place}`, user('owner'))).statusCode).toBe(204);
    for (const x of photos) expect(await stored(place, x)).toBe(false);
  });

  it('зураг биш, хэт том, JSON, байхгүй цэг → 4xx', async () => {
    const o = user('owner');
    const base = `/v1/places/${await newPlace()}/photos`;
    expect((await api.post(base, o, Buffer.from('<svg onload="x"/>'), TYPE)).statusCode).toBe(400);
    expect((await api.post(base, o, { a: 1 })).statusCode).toBe(415);
    expect((await api.post(base, o, JPEG, { 'content-type': 'image/svg+xml' })).statusCode).toBe(415);
    const big = Buffer.concat([JPEG, Buffer.alloc(MAX_IMAGE_BYTES)]);
    expect((await api.post(base, o, big, TYPE)).statusCode).toBe(413);
    expect((await api.post('/v1/places/00000000-0000-4000-8000-000000000000/photos', o, JPEG, TYPE)).statusCode).toBe(404);
    expect((await api.get(`${base}/nope`, o)).statusCode).toBe(404);
    expect((await api.get(base, o)).json()).toEqual({ data: [] });
  });

  it('хязгаар: зэрэг илгээсэн ч нэг цэгт MAX_PHOTOS-оос хэтрэхгүй', async () => {
    const place = await newPlace();
    const base = `/v1/places/${place}/photos`;
    for (let i = 0; i < MAX_PHOTOS - 1; i += 1) await add(place);
    const res = await Promise.all([1, 2, 3].map(() => api.post(base, user('owner'), JPEG, TYPE)));
    expect(res.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
    expect(((await api.get(base, user('owner'))).json() as { data: unknown[] }).data).toHaveLength(MAX_PHOTOS);
  });

  it('объект сан унтарсан: нэмэх, унших → 503, бүртгэл үүсэхгүй; жагсаалт, цэг устгах ажиллана', async () => {
    const o = user('owner');
    const place = await newPlace();
    const base = `/v1/places/${place}/photos`;
    const photo = await add(place);
    expect((await down.post(base, o, JPEG, TYPE)).statusCode).toBe(503);
    expect((await down.get(`${base}/${photo}`, o)).statusCode).toBe(503);
    expect(((await down.get(base, o)).json() as { data: unknown[] }).data).toHaveLength(1);
    expect((await down.delete(`/v1/places/${place}`, o)).statusCode).toBe(204);
  });
});
