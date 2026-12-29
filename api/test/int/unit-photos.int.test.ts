// /v1/units/{unit_id}/photos (M06): нэмэх, унших, устгах, хязгаар, эрх; объект санд юу үлдэх, сан унтарвал 503.
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { MAX_IMAGE_BYTES } from '../../src/common/image';
import { createPool } from '../../src/db/pool';
import { documentFileKey } from '../../src/units/unit-documents.controller';
import { MAX_PHOTOS, unitPhotoKey } from '../../src/units/unit-photos.controller';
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

const newUnit = async (): Promise<string> => {
  const res = await api.post('/v1/units', user('owner'), { name: 'photo' });
  expect(res.statusCode).toBe(201);
  return (res.json() as { id: string }).id;
};
const add = async (unit: string): Promise<string> => {
  const res = await api.post(`/v1/units/${unit}/photos`, user('owner'), JPEG, TYPE);
  expect(res.statusCode).toBe(201);
  return (res.json() as { id: string }).id;
};
const exists = async (Key: string): Promise<boolean> => {
  try {
    await s3.send(new GetObjectCommand({ Bucket: 'nomada-files', Key }));
    return true;
  } catch (err) {
    if (err instanceof Error && err.name === 'NoSuchKey') return false;
    throw err;
  }
};
const stored = (unit: string, photo: string): Promise<boolean> => exists(unitPhotoKey(small.tenant.id, unit, photo));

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
  await owner.query(`DELETE FROM units WHERE name = 'photo'`);
  s3.destroy();
  await api.close();
  await down.close();
  await owner.end();
});

describe('/v1/units/{unit_id}/photos', () => {
  it('нэмэх → жагсаах → файлыг унших → устгах (объект хамт)', async () => {
    const unit = await newUnit();
    const base = `/v1/units/${unit}/photos`;
    const photo = await add(unit);
    const v = user('dispatcher');
    const weak = user('viewer');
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
    expect((await api.delete(`${base}/${photo}`, weak)).statusCode).toBe(403);
    expect((await api.post(base, weak, JPEG, TYPE)).statusCode).toBe(403);
    expect((await api.delete(`${base}/${photo}`, user('owner'))).statusCode).toBe(204);
    expect((await api.get(`${base}/${photo}`, v)).statusCode).toBe(404);
    expect(await stored(unit, photo)).toBe(false);
  });

  it('бүлгийн эрхгүй хэрэглэгчид, архивласан машинд → 404; сэргээхэд зураг хэвээр', async () => {
    const o = user('owner');
    const unit = await newUnit();
    const photo = await add(unit);
    const base = `/v1/units/${unit}/photos`;
    const v = user('viewer');
    for (const path of [base, `${base}/${photo}`]) expect((await api.get(path, v)).statusCode).toBe(404);
    expect((await api.post(`/v1/units/${unit}/archive`, o)).statusCode).toBeLessThan(300);
    expect((await api.get(base, o)).statusCode).toBe(404);
    expect((await api.post(base, o, JPEG, TYPE)).statusCode).toBe(404);
    expect((await api.delete(`${base}/${photo}`, o)).statusCode).toBe(404);
    expect((await api.post(`/v1/units/${unit}/restore`, o)).statusCode).toBeLessThan(300);
    expect((await api.get(`${base}/${photo}`, o)).statusCode).toBe(200);
  });

  it('буруу нэмсэн машиныг устгахад зураг, баримтын файл хамт устна', async () => {
    const o = user('owner');
    const unit = await newUnit();
    const photo = await add(unit);
    const doc = (await api.post(`/v1/units/${unit}/documents`, o, { kind: 'insurance', expires_on: '2027-06-01' })).json() as { id: string };
    const file = (await api.post(`/v1/unit-documents/${doc.id}/files`, o, JPEG, TYPE)).json() as { id: string };
    const keys = [unitPhotoKey(small.tenant.id, unit, photo), documentFileKey(small.tenant.id, doc.id, file.id)];
    for (const k of keys) expect(await exists(k)).toBe(true);
    expect((await api.delete(`/v1/units/${unit}`, o)).statusCode).toBe(204);
    for (const k of keys) expect(await exists(k)).toBe(false);
    const left = await owner.query(
      'SELECT id FROM unit_photos WHERE unit_id = $1 UNION ALL SELECT id FROM unit_documents WHERE unit_id = $1', [unit]);
    expect(left.rowCount).toBe(0);
  });

  it('зураг биш, хэт том, JSON, байхгүй машин → 4xx', async () => {
    const o = user('owner');
    const base = `/v1/units/${await newUnit()}/photos`;
    expect((await api.post(base, o, Buffer.from('<svg onload="x"/>'), TYPE)).statusCode).toBe(400);
    expect((await api.post(base, o, { a: 1 })).statusCode).toBe(415);
    expect((await api.post(base, o, JPEG, { 'content-type': 'image/svg+xml' })).statusCode).toBe(415);
    const big = Buffer.concat([JPEG, Buffer.alloc(MAX_IMAGE_BYTES)]);
    expect((await api.post(base, o, big, TYPE)).statusCode).toBe(413);
    expect((await api.post('/v1/units/00000000-0000-4000-8000-000000000000/photos', o, JPEG, TYPE)).statusCode).toBe(404);
    expect((await api.get(`${base}/nope`, o)).statusCode).toBe(404);
    expect((await api.get(base, o)).json()).toEqual({ data: [] });
  });

  it('хязгаар: зэрэг илгээсэн ч нэг машинд MAX_PHOTOS-оос хэтрэхгүй', async () => {
    const unit = await newUnit();
    const base = `/v1/units/${unit}/photos`;
    for (let i = 0; i < MAX_PHOTOS - 1; i += 1) await add(unit);
    const res = await Promise.all([1, 2, 3].map(() => api.post(base, user('owner'), JPEG, TYPE)));
    expect(res.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
    expect(((await api.get(base, user('owner'))).json() as { data: unknown[] }).data).toHaveLength(MAX_PHOTOS);
  });

  it('объект сан унтарсан: нэмэх, унших → 503, бүртгэл үүсэхгүй; жагсаалт, ажиллана', async () => {
    const o = user('owner');
    const unit = await newUnit();
    const base = `/v1/units/${unit}/photos`;
    const photo = await add(unit);
    expect((await down.post(base, o, JPEG, TYPE)).statusCode).toBe(503);
    expect((await down.get(`${base}/${photo}`, o)).statusCode).toBe(503);
    expect(((await down.get(base, o)).json() as { data: unknown[] }).data).toHaveLength(1);
  });
});
