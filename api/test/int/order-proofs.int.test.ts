// Хүргэлтийн баталгаа (M07, ADR-0021 §6): файл, төлөвтэй хамт, залруулга, байршил, эрх; сан унтарсан үе.
import { randomUUID } from 'node:crypto';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { orderFileKey } from '../../src/orders/order-files.controller';
import type { OrderView } from '../../src/orders/orders.controller';
import type { ProofView } from '../../src/orders/proofs';
import { buildSeed, type SeedUser, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';
import { type FakeValhalla, fakeValhalla } from './helpers/valhalla';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
const user = (login: string) => t.users.find((x) => x.email.startsWith(`${login}@`)) as SeedUser;
const o = user('dispatcher');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 7)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]);
const drop = { address: 'proof', location: { lat: 47.9, lon: 106.9 } };
type Detail = OrderView & { proofs: ProofView[]; events: unknown[] };

let owner: Pool;
let api: TestApp;
let down: TestApp;
let valhalla: FakeValhalla;
let unit = '';

const make = async (): Promise<string> => ((await api.post('/v1/orders', o, { dropoff: drop })).json() as OrderView).id;
const upload = async (order: string, bytes = JPEG, type = 'image/jpeg'): Promise<string> => {
  const r = await api.post(`/v1/orders/${order}/files`, o, bytes, { 'content-type': type });
  expect(r.statusCode).toBe(201);
  return (r.json() as { id: string }).id;
};
const deliver = (order: string, body: object = {}, app = api) =>
  app.post(`/v1/orders/${order}/status`, o, { status: 'delivered', ...body });
const prove = (order: string, body: object) => api.post(`/v1/orders/${order}/proofs`, o, body);
const detail = async (order: string): Promise<Detail> => (await api.get(`/v1/orders/${order}`, o)).json() as Detail;

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  valhalla = await fakeValhalla();
  api = await startApp({ VALHALLA_URL: valhalla.url });
  down = await startApp({ CLICKHOUSE_URL: 'http://127.0.0.1:1', S3_ENDPOINT: 'http://127.0.0.1:1', S3_TIMEOUT_MS: '1000' });
  const q = `SELECT id::text AS id FROM units WHERE tenant_id = $1 AND status = 'active' ORDER BY id LIMIT 1`;
  unit = (await owner.query<{ id: string }>(q, [t.tenant.id])).rows[0]?.id ?? '';
}, 300_000);
afterAll(async () => {
  for (const x of ['order_events', 'route_stop_orders', 'orders', 'routes']) await owner.query(`DELETE FROM ${x} WHERE tenant_id = $1`, [t.tenant.id]);
  await api.close();
  await down.close();
  valhalla.close();
  await owner.end();
});

describe('хүргэлтийн баталгаа', () => {
  it('файл илгээж, төлөвтэй хамт хадгална; давтахад хоёр болохгүй', async () => {
    const id = await make();
    const photos = [await upload(id), await upload(id)];
    const signature = await upload(id, PNG, 'image/png');
    const body = {
      action_id: randomUUID(),
      proof: { recipient: ' Бат ', note: 'Хаалганд', photos, signature, location: { lat: 47.9, lon: 106.91, accuracy_m: 8 } },
    };
    expect((await deliver(id, body)).json()).toMatchObject({ status: 'delivered' });
    expect((await deliver(id, body)).statusCode).toBe(200);
    const d = await detail(id);
    expect(d.proofs).toHaveLength(1);
    expect(d.proofs[0]).toMatchObject({
      version: 1, current: true, attempt: 1, recipient: 'Бат', note: 'Хаалганд', reason: null, photos, signature,
      location: { lat: 47.9, lon: 106.91, source: 'device', accuracy_m: 8 }, far: true, actor: o.displayName,
    });
    expect(d.proofs[0]?.distance_m).toBeGreaterThan(700);
    const file = await api.get(`/v1/orders/${id}/files/${signature}`, o);
    expect(file.statusCode).toBe(200);
    expect(file.headers).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=3600' });
    expect(file.rawPayload.equals(PNG)).toBe(true);
  });

  it('залруулга: шинэ хувилбар, шалтгаан заавал, байршил хэвээр; дахин хүргэвэл өмнөх нь хүчингүй', async () => {
    const id = await make();
    expect((await prove(id, { recipient: 'Бат' })).statusCode).toBe(409);
    const at = { lat: 47.9, lon: 106.9 };
    await deliver(id, { proof: { recipient: 'Бат', location: at } });
    expect((await prove(id, { recipient: 'Болд' })).statusCode).toBe(400);
    const fix = { recipient: 'Болд', reason: 'Нэр буруу', action_id: randomUUID() };
    const r = await prove(id, fix);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ version: 2, current: true, recipient: 'Болд', reason: 'Нэр буруу', location: { ...at, source: 'device' }, far: false });
    expect((await prove(id, fix)).json()).toMatchObject({ version: 2 });
    expect((await detail(id)).proofs.map((x) => [x.version, x.current, x.recipient])).toEqual([[2, true, 'Болд'], [1, false, 'Бат']]);

    await api.post(`/v1/orders/${id}/status`, o, { status: 'new', note: 'Буруу хаяг' });
    expect((await detail(id)).proofs.some((x) => x.current)).toBe(false);
    await deliver(id);
    expect((await detail(id)).proofs.some((x) => x.current)).toBe(false);
    // Шинэ хүргэлтийн анхны баталгаа: шалтгаан хэрэггүй.
    expect((await prove(id, { recipient: 'Сараа' })).json()).toMatchObject({ version: 3, current: true, reason: null, location: null });
  });

  it('буруу утга, өөр захиалгын файл, өөр захиалгын action_id', async () => {
    const [a, b] = [await make(), await make()];
    const foreign = await upload(b);
    const f = await upload(a);
    for (const proof of [{}, { note: 'x' }, { photos: [f, f] }, { photos: [f], signature: f }, { photos: Array.from({ length: 6 }, () => randomUUID()) },
      { recipient: 'x'.repeat(201) }, { photos: [foreign] }, { photos: [randomUUID()] }, { recipient: 'x', location: { lat: 91, lon: 0 } }]) {
      expect((await deliver(a, { proof })).statusCode, JSON.stringify(proof)).toBe(400);
    }
    expect((await api.post(`/v1/orders/${a}/status`, o, { status: 'cancelled', proof: { recipient: 'x' } })).statusCode).toBe(400);
    expect((await detail(a)).status).toBe('new');
    const action_id = randomUUID();
    await deliver(b);
    expect((await prove(b, { recipient: 'x', action_id })).statusCode).toBe(201);
    await deliver(a);
    expect((await prove(a, { recipient: 'x', action_id })).statusCode).toBe(409);
    expect((await api.post(`/v1/orders/${a}/files`, o, Buffer.from('<svg/>'), { 'content-type': 'image/png' })).statusCode).toBe(400);
    expect((await api.post(`/v1/orders/${a}/files`, o, {})).statusCode).toBe(415);
    expect((await api.get(`/v1/orders/${a}/files/${foreign}`, o)).statusCode).toBe(404);
  });

  it('төхөөрөмжийн байршилгүй бол машины тухайн үеийн байрлал; ClickHouse унтарсан ч хүргэлт бүртгэгдэнэ', async () => {
    const [a, b] = [await make(), await make()];
    const r = await api.post('/v1/routes', user('owner'), {
      unit_id: unit, start_at: new Date().toISOString(), stops: [a, b].map((x) => ({ orders: [{ order_id: x, action: 'dropoff' }] })),
    });
    expect(r.statusCode).toBe(201);
    const when = Date.now() - 3 * 3_600_000;
    const stamp = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
    // Хамгийн ойр нь 60 секундийн өмнөх; чанар муу, 5 минутаас хол цэгийг авахгүй.
    const rows = ([[-60_000, 47.901, 'OK'], [90_000, 47.95, 'OK'], [5_000, 40, 'JUMP'], [400_000, 41, 'OK']] as const).map(
      ([d, lat, q], i) =>
        `('${t.tenant.id}', '${unit}', '${stamp(when + d)}', '${stamp(when + d)}', 'ok', 'teltonika', '${randomUUID()}', 0, ${String(9000 + i)}, true, ${String(lat)}, 106.9, 0, 0, true, '${q}', NULL)`,
    );
    const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
      method: 'POST',
      headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' },
      body: `INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id, record_index,
        dedupe_hash, has_position, latitude, longitude, speed_kmh, course_deg, valid, quality, ignition) VALUES ${rows.join(',')}`,
      signal: AbortSignal.timeout(30_000),
    });
    expect(res.ok, await res.text()).toBe(true);
    const occurred_at = new Date(when).toISOString();
    await deliver(a, { occurred_at, proof: { recipient: 'Бат' } });
    expect((await detail(a)).proofs[0]).toMatchObject({ location: { lat: 47.901, lon: 106.9, source: 'unit', accuracy_m: null }, far: false, delivered_at: occurred_at });

    expect((await deliver(b, { occurred_at, proof: { recipient: 'Дорж' } }, down)).statusCode).toBe(200);
    expect((await detail(b)).proofs[0]).toMatchObject({ recipient: 'Дорж', location: null, distance_m: null, far: false });
    // Дараа нь залруулахад байршил нь хүргэсэн цагаар олдоно.
    expect((await prove(b, { recipient: 'Дорж', reason: 'x' })).json()).toMatchObject({ location: { source: 'unit', lat: 47.901 } });
    const f = await down.post(`/v1/orders/${b}/files`, o, JPEG, { 'content-type': 'image/jpeg' });
    expect(f.statusCode).toBe(503);
  });

  it('хавсаргаагүй хуучин файл устаж, хавсаргасан нь үлдэнэ', async () => {
    const id = await make();
    const [kept, loose] = [await upload(id), await upload(id)];
    await deliver(id, { proof: { photos: [kept] } });
    await owner.query(`UPDATE order_files SET created_at = now() - interval '8 days' WHERE order_id = $1`, [id]);
    await upload(id);
    expect((await api.get(`/v1/orders/${id}/files/${kept}`, o)).statusCode).toBe(200);
    expect((await api.get(`/v1/orders/${id}/files/${loose}`, o)).statusCode).toBe(404);
    const s3 = new S3Client({ endpoint: inject('s3Url'), region: 'us-east-1', forcePathStyle: true, credentials: { accessKeyId: 'nomada', secretAccessKey: 'nomada_s3_local' } });
    await expect(s3.send(new GetObjectCommand({ Bucket: 'nomada-files', Key: orderFileKey(t.tenant.id, id, loose) }))).rejects.toThrow();
    s3.destroy();
  });

  it('orders.manage-гүй хүн', async () => {
    const id = await make();
    const f = await upload(id);
    const v = user('viewer');
    expect((await api.post(`/v1/orders/${id}/files`, v, JPEG, { 'content-type': 'image/jpeg' })).statusCode).toBe(403);
    expect((await api.get(`/v1/orders/${id}/files/${f}`, v)).statusCode).toBe(403);
    expect((await api.post(`/v1/orders/${id}/proofs`, v, { recipient: 'x' })).statusCode).toBe(403);
  });
});
