// API түлхүүрээр уншсан өгөгдлийн бүртгэл (ADR-0047): ямар түлхүүр, ямар өдөр, ямар машин, ямар хугацаа.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { ApiKeyRead, ReadUnit } from '../../src/api-keys/api-key-reads.controller';
import { READ_KINDS } from '../../src/auth/api-key';
import { KeyReads } from '../../src/auth/key-reads';
import { DatabaseService } from '../../src/db/database.service';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
const user = (login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user('owner');
const DAY = 86_400_000;

let api: TestApp;
let owner: Pool;
let key: { api_key: { id: string }; key: string };
const log = async (q = '') => (await api.get(`/v1/api-key-reads?${q}`, boss)).json() as { data: ApiKeyRead[]; next_cursor: string | null };

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
  const r = await api.post('/v1/api-keys', boss, { name: 'reads int', scopes: ['units:read', 'states:read', 'tracks:read'] });
  expect(r.statusCode, r.rawPayload.toString()).toBe(201);
  key = r.json() as typeof key;
}, 300_000);
afterAll(async () => {
  await owner.query('DELETE FROM api_keys WHERE id = $1', [key.api_key.id]);
  await api.close();
  await owner.end();
});

describe('/v1/api-key-reads', () => {
  it('юу гарсныг бичнэ, бусдыг бичихгүй; цуцалсан түлхүүрийнх ч харагдана', async () => {
    const other = await startApp();
    const get = (url: string) => other.get(url, undefined, { 'x-api-key': key.key });
    const units = ((await get('/v1/units?limit=2&fields=name')).json() as { data: { id: string }[] }).data.map((u) => u.id);
    await get('/v1/units?limit=2');
    const [a = '', b = ''] = units;
    const now = Date.now();
    const track = (from: number, to: number) =>
      get(`/v1/units/${a}/track?from=${new Date(now - from * DAY).toISOString()}&to=${new Date(now - to * DAY).toISOString()}`);
    expect((await track(20, 19)).statusCode).toBe(200);
    expect((await track(1, 0)).statusCode).toBe(200);
    // Амжилтгүй нь: эрхгүй, буруу, олдохгүй. Хүн уншсан нь ч орохгүй.
    expect([(await get('/v1/alerts')).statusCode, (await get('/v1/units?limit=x')).statusCode,
      (await get('/v1/units/00000000-0000-4000-8000-000000000000/state')).statusCode]).toEqual([403, 400, 404]);
    await other.get('/v1/states', boss);
    await other.close();
    expect((await api.delete(`/v1/api-keys/${key.api_key.id}`, boss)).statusCode).toBe(204);

    const { data } = await log(`api_key_id=${key.api_key.id}`);
    const listed = data.find((r) => r.kind === 'units');
    expect(listed).toMatchObject({
      api_key: { id: key.api_key.id, name: 'reads int', revoked: true }, data_from: null, data_to: null, requests: 2, records: 4, unit_count: 2, ips: ['127.0.0.1'],
    });
    expect(data.map((r) => r.kind).sort()).toEqual(['tracks', 'tracks', 'units']);
    const periods = data.filter((r) => r.kind === 'tracks').map((r) => [r.data_from, r.data_to, r.unit_count]);
    const day = async (ms: number) =>
      (await owner.query<{ d: string }>('SELECT (to_timestamp($1 / 1000.0) AT TIME ZONE timezone)::date::text AS d FROM tenants WHERE id = $2', [ms, t.tenant.id])).rows[0]?.d;
    expect(periods).toHaveLength(2);
    expect(periods).toEqual(expect.arrayContaining([
      [await day(now - 20 * DAY), await day(now - 19 * DAY), 1], [await day(now - DAY), await day(now), 1]]));

    // Машинаар: b нь жагсаалтад л орсон.
    expect((await log(`unit_id=${b}`)).data.map((r) => r.kind)).toEqual(['units']);
    expect((await log(`unit_id=${a}&kind=tracks`)).data).toHaveLength(2);
    const first = await log('limit=1');
    const next = await log(`limit=200&after=${first.next_cursor ?? ''}`);
    const both = [...first.data, ...next.data];
    expect(new Set(both.map((r) => r.id)).size).toBe(both.length);
    const all = (await log('limit=200')).data;
    expect(both.map((r) => r.id)).toEqual(all.map((r) => r.id));
    // Шинэ нь эхэндээ, өдөр дотроо эхэлсэн цагаар.
    expect(all.map((r) => r.first_at)).toEqual(all.map((r) => r.first_at).sort().reverse());

    const path = `/v1/api-key-reads/${listed?.id ?? ''}/units`;
    const p1 = (await api.get(`${path}?limit=1`, boss)).json() as { data: ReadUnit[]; next_cursor: string };
    const p2 = (await api.get(`${path}?limit=1&after=${p1.next_cursor}`, boss)).json() as { data: ReadUnit[]; next_cursor: null };
    expect([...p1.data, ...p2.data].map((u) => u.id).sort()).toEqual([...units].sort());
    expect(p2.next_cursor).toBeNull();
  }, 60_000);

  it('дараагийн багц нэмэгдэнэ: машин давхардахгүй, өдөр нь байгууллагын бүсээр', async () => {
    const pool = createPool({ connectionString: inject('appUrl'), max: 1, connectTimeoutMs: 10_000, applicationName: 't' });
    const log2 = new KeyReads(new DatabaseService(pool, seedOpts));
    const [u1 = '', u2 = ''] = t.units.map((u) => u.id);
    const at = Date.parse('2026-03-10T16:59:00Z'); // Ховдод 23:59
    const add = (o: object) => {
      log2.add(t.tenant.id, { key: key.api_key.id, kind: 'trips', from: null, to: null, at, records: 1, units: [u1], ip: '10.0.0.1', ...o });
    };
    add({});
    add({ at: at + 120_000 });
    await log2.flush();
    add({ units: [u1, u2], ip: '10.0.0.2' });
    // Ирээдүйн төгсгөл уншсан өдрөөр хязгаарлагдана.
    add({ from: at - DAY, to: at + 30 * DAY });
    await log2.flush();
    // Санд зөвшөөрөөгүй төрөл багцыг бүхэлд нь гацаана.
    for (const kind of READ_KINDS) add({ kind, at: at - DAY });
    await log2.flush();
    await pool.end();
    expect(new Set((await log(`api_key_id=${key.api_key.id}&limit=200`)).data.filter((r) => r.day === '2026-03-09').map((r) => r.kind))).toEqual(new Set(READ_KINDS));
    const data = (await log(`api_key_id=${key.api_key.id}&kind=trips`)).data.filter((r) => r.day !== '2026-03-09');
    expect(data.map((r) => [r.day, r.data_from, r.data_to, r.requests, r.unit_count, r.ips])).toEqual(expect.arrayContaining([
      ['2026-03-11', null, null, 1, 1, ['10.0.0.1']],
      ['2026-03-10', null, null, 2, 2, ['10.0.0.1', '10.0.0.2']],
      ['2026-03-10', '2026-03-09', '2026-03-10', 1, 1, ['10.0.0.1']],
    ]));
    expect(data).toHaveLength(3);
  });

  it('эрх ба буруу асуулт', async () => {
    expect((await api.get('/v1/api-key-reads', user('dispatcher'))).statusCode).toBe(403);
    expect((await api.get('/v1/api-key-reads/00000000-0000-4000-8000-000000000000/units', boss)).statusCode).toBe(404);
    for (const q of ['kind=x', 'api_key_id=x', 'unit_id=x', 'after=x', 'limit=0', 'x=1']) expect((await api.get(`/v1/api-key-reads?${q}`, boss)).statusCode, q).toBe(400);
  });
});
