// Машины баримт бичиг (M06): төлөв, сунгалт, шүүлт, хуудаслалт, файл, эрх, бүлэг, архив.
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MAX_IMAGE_BYTES, MAX_PDF_BYTES } from '../../src/common/image';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { documentFileKey, MAX_FILES, type UnitDocument } from '../../src/units/unit-documents.controller';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small] = buildSeed() as [TenantSeed, ...TenantSeed[]];
const user = (login: string) => {
  const u = small.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const o = user('owner');
const PREFIX = 'it-doc-';
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(3000, 65)]);
const AS_PDF = { 'content-type': 'application/pdf' };

let owner: Pool;
let api: TestApp;
let down: TestApp;
let s3: S3Client;

/** Байгууллагын цагаар өнөөдрөөс n хоног. */
const day = async (n: number): Promise<string> =>
  (await owner.query<{ d: string }>(`SELECT ((now() AT TIME ZONE timezone)::date + $2::int)::text AS d FROM tenants WHERE id = $1`, [small.tenant.id, n]))
    .rows[0]?.d ?? '';
const newUnit = async (name: string): Promise<string> => {
  const r = await api.post('/v1/units', o, { name: `${PREFIX}${name}` });
  expect(r.statusCode).toBe(201);
  return (r.json() as { id: string }).id;
};
const make = async (unit: string, body: object): Promise<UnitDocument> => {
  const r = await api.post(`/v1/units/${unit}/documents`, o, body);
  expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
  return r.json() as UnitDocument;
};
const list = async (q: string, u = o): Promise<UnitDocument[]> => {
  const r = await api.get(`/v1/unit-documents?${q}`, u);
  expect(r.statusCode, JSON.stringify(r.json())).toBe(200);
  return (r.json() as { data: UnitDocument[] }).data;
};
const stored = async (doc: string, file: string): Promise<boolean> => {
  try {
    await s3.send(new GetObjectCommand({ Bucket: 'nomada-files', Key: documentFileKey(small.tenant.id, doc, file) }));
    return true;
  } catch (err) {
    if (err instanceof Error && err.name === 'NoSuchKey') return false;
    throw err;
  }
};
const cleanup = () => owner.query(`DELETE FROM units WHERE name LIKE '${PREFIX}%'`);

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
beforeEach(cleanup);
afterAll(async () => {
  await cleanup();
  s3.destroy();
  await api.close();
  await down.close();
  await owner.end();
});

describe('машины баримт', () => {
  it('төлөв: байгууллагын өдрөөр; сунгасан нь хуучныг солино, хугацаагүй нь үгүй', async () => {
    const unit = await newUnit('төлөв');
    const add = async (kind: string, n: number | null, title?: string) =>
      make(unit, { kind, ...(title ? { title } : {}), expires_on: n === null ? null : await day(n) });
    const old = await add('insurance', -3);
    expect(old).toMatchObject({ state: 'expired', days_left: -3, unit: { id: unit, name: `${PREFIX}төлөв` }, files: [], number: null });
    expect(await add('inspection', 0)).toMatchObject({ state: 'expiring', days_left: 0 });
    expect(await add('permit', 30, 'А')).toMatchObject({ state: 'expiring' });
    expect(await add('permit', 31, 'Б')).toMatchObject({ state: 'valid' });
    expect(await add('insurance', null)).toMatchObject({ state: 'no_expiry', days_left: null });
    const q = `unit_id=${unit}`;
    expect((await list(q)).map((d) => d.state)).toEqual(['expired', 'expiring', 'expiring', 'valid', 'no_expiry']);
    expect((await api.get('/v1/unit-documents/summary', o)).json()).toMatchObject({ expired: 1, expiring: 2 });

    const renewed = await add('insurance', 365);
    expect((await list(q)).some((d) => d.id === old.id)).toBe(false);
    expect(await list(`${q}&state=replaced`)).toMatchObject([{ id: old.id, days_left: null }]);
    expect(await list(`${q}&include_replaced=true`)).toHaveLength(6);
    // Шинийг нь устгавал хуучин нь дахин хүчинтэй сүүлийнх болно.
    expect((await api.delete(`/v1/unit-documents/${renewed.id}`, o)).statusCode).toBe(204);
    expect((await list(`${q}&state=expired`)).map((d) => d.id)).toEqual([old.id]);
  });

  it('хуудаслалт: ижил өдөр, хугацаагүй нь давхцахгүй, алдагдахгүй; хайлт', async () => {
    const unit = await newUnit('хуудас');
    const on = await day(100);
    for (const [i, expires_on] of [on, on, on, null, null].entries()) await make(unit, { kind: 'other', title: `Т${String(i)}`, expires_on, number: `АБ ${String(i)}` });
    const seen: string[] = [];
    let after = '';
    for (let i = 0; i < 5; i += 1) {
      const r = (await api.get(`/v1/unit-documents?unit_id=${unit}&limit=2${after}`, o)).json() as { data: UnitDocument[]; next_cursor: string | null };
      seen.push(...r.data.map((d) => d.id));
      if (r.next_cursor === null) break;
      after = `&after=${r.next_cursor}`;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect((await list(`q=${encodeURIComponent('аб3')}`)).map((d) => d.number)).toEqual(['АБ 3']);
    expect((await list(`q=${encodeURIComponent(`${PREFIX}Хуу`)}`))).toHaveLength(5);
    expect((await api.get('/v1/unit-documents?after=%%%', o)).statusCode).toBe(400);
    expect((await api.get('/v1/unit-documents?after=aGk', o)).statusCode).toBe(400);
  });

  it('засах: илгээсэн талбар л; дүрэм хуучин утгатай нийлж шалгагдана', async () => {
    const unit = await newUnit('засах');
    const d = await make(unit, { kind: 'insurance', number: ' Д-1 ', issuer: 'Даатгал ХХК', issued_on: '2026-01-10', expires_on: '2027-01-09', note: '' });
    expect(d).toMatchObject({ number: 'Д-1', note: null });
    const url = `/v1/unit-documents/${d.id}`;
    expect((await api.patch(url, o, { number: 'Д-2' })).json()).toMatchObject({ number: 'Д-2', issuer: 'Даатгал ХХК', issued_on: '2026-01-10', expires_on: '2027-01-09' });
    expect((await api.patch(url, o, { issuer: null })).json()).toMatchObject({ number: 'Д-2', issuer: null });
    expect((await api.patch(url, o, { expires_on: '2026-01-09' })).statusCode).toBe(400);
    expect((await api.patch(url, o, { kind: 'other' })).statusCode).toBe(400);
    expect((await api.patch(url, o, { unit_id: unit })).statusCode).toBe(400);
    for (const bad of [{}, { kind: 'x' }, { kind: 'other' }, { kind: 'permit', expires_on: '2026-02-30' }, { kind: 'permit', title: 'а'.repeat(101) }]) {
      expect((await api.post(`/v1/units/${unit}/documents`, o, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
  });

  it('файл: PDF татагдах файлаар, зураг дэлгэцээр; баримттай хамт объект сангаас устана', async () => {
    const d = await make(await newUnit('файл'), { kind: 'insurance' });
    const base = `/v1/unit-documents/${d.id}/files`;
    const pdf = (await api.post(base, o, PDF, AS_PDF)).json() as { id: string };
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 1)]);
    const img = (await api.post(base, o, png, { 'content-type': 'image/png' })).json() as { id: string };
    const got = await api.get(`${base}/${pdf.id}`, o);
    expect(got.rawPayload.equals(PDF)).toBe(true);
    expect(got.headers).toMatchObject({ 'content-type': 'application/pdf', 'x-content-type-options': 'nosniff', 'content-disposition': 'attachment; filename="document.pdf"' });
    expect((await api.get(`${base}/${img.id}`, o)).headers['content-disposition']).toBe('inline');
    expect((await list(`unit_id=${d.unit.id}`))[0]?.files.map((f) => [f.id, f.content_type, f.size_bytes])).toEqual([
      [pdf.id, 'application/pdf', PDF.length],
      [img.id, 'image/png', png.length],
    ]);
    expect((await api.delete(`${base}/${img.id}`, o)).statusCode).toBe(204);
    expect((await api.delete(`${base}/${img.id}`, o)).statusCode).toBe(404);
    expect([await stored(d.id, img.id), await stored(d.id, pdf.id)]).toEqual([false, true]);
    expect((await api.delete(`/v1/unit-documents/${d.id}`, o)).statusCode).toBe(204);
    expect(await stored(d.id, pdf.id)).toBe(false);
  });

  it('файл: буруу агуулга, төрөл, хэмжээ, тоо → 4xx; сан унтарвал 503, бүртгэл үлдэхгүй', async () => {
    const d = await make(await newUnit('буруу'), { kind: 'insurance' });
    const base = `/v1/unit-documents/${d.id}/files`;
    expect((await api.post(base, o, Buffer.from('<html>'), AS_PDF)).statusCode).toBe(400);
    expect((await api.post(base, o, { a: 1 })).statusCode).toBe(415);
    expect((await api.post(base, o, Buffer.concat([PDF, Buffer.alloc(MAX_IMAGE_BYTES)]), AS_PDF)).statusCode).toBe(201);
    expect((await api.post(base, o, Buffer.concat([PDF, Buffer.alloc(MAX_PDF_BYTES)]), AS_PDF)).statusCode).toBe(413);
    expect((await down.post(base, o, PDF, AS_PDF)).statusCode).toBe(503);
    for (let i = 1; i < MAX_FILES - 1; i += 1) expect((await api.post(base, o, PDF, AS_PDF)).statusCode).toBe(201);
    const res = await Promise.all([1, 2, 3].map(() => api.post(base, o, PDF, AS_PDF)));
    expect(res.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
  });

  it('эрх: units.configure-гүй бол 403; бүлгийн хүнд өөрийн машиных; архивласан машиных харагдахгүй', async () => {
    const [inside, outside] = [await newUnit('дотор'), await newUnit('гадна')];
    const a = await make(inside, { kind: 'insurance', expires_on: await day(3) });
    const b = await make(outside, { kind: 'insurance', expires_on: await day(3) });
    const v = user('viewer');
    expect((await api.get('/v1/unit-documents', v)).statusCode).toBe(403);
    expect((await api.get('/v1/unit-documents/summary', v)).statusCode).toBe(403);
    expect((await api.post(`/v1/units/${inside}/documents`, v, { kind: 'insurance' })).statusCode).toBe(403);
    expect((await api.delete(`/v1/unit-documents/${a.id}`, v)).statusCode).toBe(403);

    const g = await owner.query<{ id: string }>(`INSERT INTO unit_groups (id, tenant_id, name) VALUES (gen_random_uuid(), $1, '${PREFIX}g') RETURNING id`, [small.tenant.id]);
    const group = g.rows[0]?.id;
    try {
      await owner.query('INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES ($1, $2, $3)', [small.tenant.id, group, inside]);
      await owner.query('INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES ($1, $2, $3)', [small.tenant.id, o.id, group]);
      await owner.query(`UPDATE users SET unit_access = 'groups' WHERE id = $1`, [o.id]);
      const ids = (await list(`q=${PREFIX}`)).map((d) => d.id);
      expect(ids).toEqual([a.id]);
      expect((await api.patch(`/v1/unit-documents/${b.id}`, o, { number: '1' })).statusCode).toBe(404);
      expect((await api.post(`/v1/units/${outside}/documents`, o, { kind: 'insurance' })).statusCode).toBe(404);
    } finally {
      await owner.query(`UPDATE users SET unit_access = 'all' WHERE id = $1`, [o.id]);
      await owner.query('DELETE FROM unit_groups WHERE id = $1', [group]);
    }
    expect((await api.post(`/v1/units/${outside}/archive`, o, {})).statusCode).toBe(200);
    expect((await list(`q=${PREFIX}`)).map((d) => d.id)).toEqual([a.id]);
    expect((await api.delete(`/v1/unit-documents/${b.id}`, o)).statusCode).toBe(404);
  });
});
