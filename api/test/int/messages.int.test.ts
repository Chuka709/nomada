// GET /v1/units/{unit_id}/messages, /messages/params (M01): байршилгүй/хүчингүй бичлэг, түүхий параметр, эрэмбэ,
// cursor, давхардал, tenant + ACL, эрх, ClickHouse унтарвал 503.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type SeedUnit, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];

let owner: Pool;
let app: TestApp;
let chDown: TestApp;

const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const unit = (t: TenantSeed, i: number): SeedUnit => {
  const u = t.units[i];
  if (!u) throw new Error('seed-д машин дутуу');
  return u;
};

async function ch(sql: string): Promise<void> {
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST',
    body: sql,
    headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(await res.text());
}

// Бусад тестийн файлын мөртэй холилдохгүй: 40 хоногийн өмнөх тусдаа цонх.
const BASE = Math.floor((Date.now() - 40 * 86_400_000) / 60_000) * 60_000;
const iso = (i: number): string => new Date(BASE + i * 60_000).toISOString();
const at = (i: number): string => iso(i).replace('T', ' ').replace('Z', '');
const window = `from=${encodeURIComponent(iso(0))}&to=${encodeURIComponent(iso(30))}`;

interface Page {
  unit_id: string;
  data: {
    device_time: string;
    position: { lat: number; valid: boolean } | null;
    quality: string | null;
    ignition: boolean | null;
    params: Record<string, number | string>;
  }[];
  next_cursor: string | null;
}

const a = unit(small, 3);
const path = `/v1/units/${a.id}/messages`;
const get = async (qs: string): Promise<Page> => {
  const res = await app.get(`${path}?${window}${qs}`, user(small, 'viewer'));
  expect(res.statusCode).toBe(200);
  return res.json() as Page;
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  const row = (tenant: string, i: number, has: boolean, valid: boolean, params: string, hash = '0'): string =>
    `('${tenant}', '${a.id}', '${at(i)}', '${at(i)}', 'ok', 'teltonika', '019b0000-0000-7000-8000-${String(i).padStart(12, '0')}', 0, ${hash}, ${String(has)}, 47.9, 106.9, 10, 90, ${String(valid)}, '${valid ? 'OK' : 'NO_FIX'}', true, ${params})`;
  await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id,
      record_index, dedupe_hash, has_position, latitude, longitude, speed_kmh, course_deg, valid, quality, ignition,
      params_float, params_int, params_str) VALUES
    ${row(small.tenant.id, 0, true, true, "{'pwr_ext': 23.452}, {'io_239': 1, 'big': 9007199254740993}, {'tag': 'AB12'}")},
    ${row(small.tenant.id, 1, true, false, "{'pwr_ext': nan}, {}, {}")},
    ${row(small.tenant.id, 2, false, false, "{}, {'io_239': 0}, {}")},
    ${row(small.tenant.id, 2, false, false, "{}, {'io_239': 0}, {}")},
    ${row(small.tenant.id, 2, true, true, "{}, {'second': 1}, {}", '18446744073709551615')},
    ${row(small.tenant.id, 30, true, true, "{}, {'outside': 1}, {}")},
    ${row(medium.tenant.id, 3, true, true, "{}, {'secret': 1}, {}")}`);
  app = await startApp();
  chDown = await startApp({ CLICKHOUSE_URL: 'http://127.0.0.1:1' });
}, 120_000);

afterAll(async () => {
  await app.close();
  await chDown.close();
  await owner.end();
});

describe('GET /v1/units/{unit_id}/messages', () => {
  it('байршилгүй, хүчингүй бичлэг ч орно; параметр төрлөө хадгална; давхардалгүй ч нэг мөчийн хоёр өөр мессеж хоёулаа', async () => {
    const page = await get('');
    expect(page.unit_id).toBe(a.id);
    expect(page.data.map((d) => d.device_time)).toEqual([iso(0), iso(1), iso(2), iso(2)]);
    expect(page.data[0]).toMatchObject({
      position: { lat: 47.9, valid: true },
      quality: 'OK',
      ignition: true,
      params: { pwr_ext: 23.452, io_239: 1, big: '9007199254740993', tag: 'AB12' },
    });
    expect(page.data[1]).toMatchObject({ position: { valid: false }, quality: 'NO_FIX', params: { pwr_ext: 'nan' } });
    expect(page.data[2]).toMatchObject({ position: null, params: { io_239: 0 } });
    expect(page.data[3]?.params).toEqual({ second: 1 });
    expect(page.next_cursor).toBeNull();
  });

  it.each([
    ['asc', ['big', 'pwr_ext', 'io_239', 'second']],
    ['desc', ['second', 'io_239', 'pwr_ext', 'big']],
  ])('order=%s: cursor-оор бүгд, нэг ч бичлэг алдахгүй', async (order, want) => {
    // Хуудасны зааг (1, 3) нэг мөчийн хоёр мессежийн дундуур ч орно.
    const first = await get(`&order=${order}&limit=${order === 'asc' ? '3' : '1'}`);
    const rest = await get(`&order=${order}&limit=3&after=${String(first.next_cursor)}`);
    const all = [...first.data, ...rest.data];
    expect(all).toHaveLength(4);
    want.forEach((k, i) => {
      expect(all[i]?.params).toHaveProperty(k);
    });
    expect(rest.next_cursor).toBeNull();
    const other = order === 'asc' ? 'desc' : 'asc';
    const bad = await app.get(
      `${path}?${window}&order=${other}&after=${String(first.next_cursor)}`,
      user(small, 'viewer'),
    );
    expect(bad.statusCode).toBe(400);
  });

  it('асаалтын утасгүй машин → ignition null, түүхий параметр хэвээр', async () => {
    await owner.query(`UPDATE units SET ignition_sensor = 'none' WHERE id = $1`, [a.id]);
    try {
      const page = await get('');
      expect(page.data.map((d) => d.ignition)).toEqual([null, null, null, null]);
      expect(page.data[0]?.params.io_239).toBe(1);
    } finally {
      await owner.query(`UPDATE units SET ignition_sensor = $2 WHERE id = $1`, [a.id, 'connected']);
    }
  });

  it('params: хугацааны доторх нэрс ба тоо, өөр tenant-ийн нэр орохгүй', async () => {
    const res = await app.get(`${path}/params?${window}`, user(small, 'viewer'));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      data: [
        { name: 'big', count: 1, numeric: true },
        { name: 'io_239', count: 2, numeric: true },
        { name: 'pwr_ext', count: 2, numeric: true },
        { name: 'second', count: 1, numeric: true },
        { name: 'tag', count: 1, numeric: false },
      ],
      truncated: false,
    });
  });

  it('series: хэсэг бүрийн бага, их, сүүлийн утга; NaN, текст, өөр tenant орохгүй', async () => {
    const v = user(small, 'viewer');
    const s = async (qs: string): Promise<unknown> => {
      const res = await app.get(`${path}/series?${window}&${qs}`, v);
      expect(res.statusCode).toBe(200);
      return (res.json() as { data: unknown }).data;
    };
    // 30 мин / 30 = минут тутам; / 10 = 3 минут тутам (0 ба 2-р минут нэг хэсэгт).
    expect(await s('name=io_239&points=30')).toEqual([
      { time: iso(0), min: 1, max: 1, last: 1 },
      { time: iso(2), min: 0, max: 0, last: 0 },
    ]);
    expect(await s('name=io_239&points=10')).toEqual([{ time: iso(2), min: 0, max: 1, last: 0 }]);
    expect(await s('name=pwr_ext')).toEqual([{ time: iso(0), min: 23.452, max: 23.452, last: 23.452 }]);
    for (const none of ['tag', 'secret', 'outside', "x'%20OR%201"]) expect(await s(`name=${none}`)).toEqual([]);
    expect((await app.get(`${path}/series?${window}`, v)).statusCode).toBe(400);
    expect((await app.get(`${path}/series?${window}&name=a&points=5000`, v)).statusCode).toBe(400);
  });

  it('CSV татсаныг үйлдлийн бүртгэлд: хэн, аль машин, ямар хугацаа', async () => {
    const v = user(small, 'viewer');
    const range = { from: iso(0), to: iso(30) };
    expect((await app.post(`${path}/exports`, v, range)).statusCode).toBe(204);
    expect((await app.post(`${path}/exports`, v, { from: iso(30), to: iso(0) })).statusCode).toBe(400);
    expect((await app.post(`${path}/exports`, user(medium, 'owner'), range)).statusCode).toBe(404);
    const log = (await app.get(`/v1/audit-log?action=export&object_type=unit_messages&object_id=${a.id}&limit=1`, user(small, 'owner'))).json() as { data: unknown[] };
    expect(log.data).toMatchObject([
      {
        action: 'export',
        actor: { kind: 'user', id: v.id },
        object: { type: 'unit_messages', id: a.id, name: a.name },
        changes: expect.arrayContaining([{ field: 'format', new: 'csv' }, { field: 'from_at', new: iso(0) }, { field: 'to_at', new: iso(30) }]) as unknown,
      },
    ]);
  });

  it.each(['', '/params', '/series'])('%s: буруу хугацаа 400, өөр tenant 404, ClickHouse унтарсан 503', async (sub) => {
    const v = user(small, 'viewer');
    const name = sub === '/series' ? '&name=io_239' : '';
    const long = `from=${encodeURIComponent(iso(0))}&to=${encodeURIComponent(iso(32 * 1440))}${name}`;
    expect((await app.get(`${path}${sub}?${long}`, v)).statusCode).toBe(400);
    expect((await app.get(`${path}${sub}`, v)).statusCode).toBe(400);
    expect((await app.get(`${path}${sub}?${window}${name}`, user(medium, 'owner'))).statusCode).toBe(404);
    expect((await chDown.get(`${path}${sub}?${window}${name}`, v)).statusCode).toBe(503);
  });
});
