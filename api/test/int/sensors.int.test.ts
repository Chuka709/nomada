// Мэдрэгч (M05, ADR-0025): тохиргоо, эрх, бодит түүх дээрх тооцоо (эх параметр, хүрээ, асаалт, тохируулга солигдсон мөч).
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import type { SensorView, SeriesView } from '../../src/sensors/sensors.controller';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small] = buildSeed() as [TenantSeed, ...TenantSeed[]];
const T = small.tenant.id;
const user = (login: string) => {
  const u = small.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const o = user('owner');
/** Харагчид ч харагддаг машин. */
let unit = '';
let path = '';

// Бусад файлын мөртэй холилдохгүй: 50 хоногийн өмнөх цонх.
const BASE = Math.floor((Date.now() - 50 * 86_400_000) / 3_600_000) * 3_600_000;
const iso = (min: number): string => new Date(BASE + min * 60_000).toISOString();
const range = { from: iso(0), to: iso(100) };
const window = `from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`;

let owner: Pool;
let app: TestApp;
let chDown: TestApp;

async function ch(sql: string): Promise<void> {
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST',
    body: sql,
    headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(await res.text());
}
const clean = () => owner.query('DELETE FROM unit_sensors WHERE tenant_id = $1', [T]);
const preview = async (body: object): Promise<SeriesView> => {
  const r = await app.post(`${path}/preview`, o, { ...range, points: 10, calibrations: [{}], ...body });
  expect(r.statusCode, JSON.stringify(r.json())).toBe(200);
  return r.json() as SeriesView;
};
const lasts = (s: SeriesView) => s.data.map((d) => d.last);
const make = async (body: object): Promise<SensorView> => {
  const r = await app.post(path, o, { name: 'Хүчдэл', kind: 'voltage', sources: [{ param: 'pwr_ext' }], ...body });
  expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
  return r.json() as SensorView;
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await clean();
  app = await startApp();
  const seen = (await app.get('/v1/units?limit=1', user('viewer'))).json() as { data: { id: string }[] };
  unit = seen.data[0]?.id ?? '';
  path = `/v1/units/${unit}/sensors`;
  await owner.query(`UPDATE units SET ignition_sensor = 'connected' WHERE id = $1`, [unit]);
  // 10 минут тутам нэг мөр: points=10 үед хэсэг бүрд нэг.
  const row = (i: number, ign: string, params: string): string =>
    `('${T}', '${unit}', '${iso(i * 10).slice(0, -1)}', '${iso(i * 10).slice(0, -1)}', 'ok', 'wialon', '019b0000-0000-7000-8000-${String(i).padStart(12, '0')}', 0, 0, false, 0, 0, false, 'NO_POSITION', ${ign}, ${params})`;
  const rows = [
    row(0, 'true', "{'pwr_ext': 28.2}, {'fuel': 0}, {}"),
    row(1, 'true', "{}, {'io_66': 27000, 'fuel': 1024}, {}"),
    row(2, 'false', "{'pwr_ext': 2.1}, {'fuel': 2048}, {}"),
    row(3, 'NULL', "{'pwr_ext': 24.0}, {'fuel': 4095}, {}"),
    row(4, 'true', "{'pwr_ext': nan}, {}, {}"),
    row(5, 'true', "{'a\\\\b': 7}, {}, {'tag': 'AB'}"),
  ];
  await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id, record_index,
      dedupe_hash, has_position, latitude, longitude, valid, quality, ignition, params_float, params_int, params_str) VALUES ${rows.join(',')}, ${rows[0] ?? ''}`);
  chDown = await startApp({ CLICKHOUSE_URL: 'http://127.0.0.1:1' });
}, 300_000);

afterAll(async () => {
  await clean();
  await app.close();
  await chDown.close();
  await owner.end();
});

describe('тооцоо', () => {
  it('эх параметр: байгаа эхнийх нь, үржүүлэгчтэй; бутархай, бүхэл аль ч төрөл; NaN, давхардал орохгүй', async () => {
    const s = await preview({ sources: [{ param: 'pwr_ext' }, { param: 'io_66', factor: 0.001 }] });
    expect(lasts(s)).toEqual([28.2, 27, 2.1, 24]);
    expect(s).toMatchObject({ records: 4, excluded: 0 });
    expect(s.data[0]?.time).toBe(iso(0));
    expect(lasts(await preview({ sources: [{ param: 'a\\b' }] }))).toEqual([7]);
    expect(await preview({ sources: [{ param: "x'] OR 1=1 --" }] })).toEqual({ data: [], records: 0, excluded: 0 });
  });

  it('хүрээ, асаалт: хасагдсан бичлэг 0 биш, байхгүй; тодорхойгүй асаалт хасагдахгүй', async () => {
    const sources = [{ param: 'pwr_ext' }];
    expect(await preview({ sources, calibrations: [{ valid_min: 5, valid_max: 28 }] })).toMatchObject({ records: 3, excluded: 2, data: [{ last: 24 }] });
    expect(lasts(await preview({ sources, only_ignition_on: true }))).toEqual([28.2, 24]);
    await owner.query(`UPDATE units SET ignition_sensor = 'none' WHERE id = $1`, [unit]);
    try {
      expect(lasts(await preview({ sources, only_ignition_on: true }))).toEqual([28.2, 2.1, 24]);
    } finally {
      await owner.query(`UPDATE units SET ignition_sensor = 'connected' WHERE id = $1`, [unit]);
    }
  });

  it('тохируулга: солигдсон мөчөөс шинэ хүснэгт; хэсэг дотор ч тасалж, урвуу хүснэгтэд бага, их зөв', async () => {
    const up = [{ x: 0, y: 0 }, { x: 1024, y: 60 }, { x: 4095, y: 400 }];
    const down = [{ x: 0, y: 100 }, { x: 4095, y: 0 }];
    const sources = [{ param: 'fuel' }];
    expect(lasts(await preview({ sources, calibrations: [{ table: up }, { valid_from: iso(30), table: down }] }))).toEqual([
      0, 60, tidyAt(2048), 0,
    ]);
    const one = await preview({ sources, to: iso(1000), calibrations: [{ table: up }, { valid_from: iso(30), table: down }] });
    expect(one.data).toEqual([
      { time: iso(20), min: 0, max: tidyAt(2048), last: tidyAt(2048) },
      { time: iso(30), min: 0, max: 0, last: 0 },
    ]);
    const inverse = await preview({ sources, to: iso(1000), calibrations: [{ table: down }] });
    expect(inverse.data).toEqual([{ time: iso(30), min: 0, max: 100, last: 0 }]);
  });
  const tidyAt = (x: number) => Number((60 + ((x - 1024) * 340) / 3071).toPrecision(10));
});

describe('тохиргоо', () => {
  it('нэмэх, жагсаах, засах, график, устгах; аудит', async () => {
    const s = await make({ unit: 'В' });
    expect(s).toMatchObject({
      name: 'Хүчдэл', unit: 'В', position: 0, show: true, only_ignition_on: false,
      sources: [{ param: 'pwr_ext', factor: 1 }], calibrations: [{ valid_from: null, valid_min: null, valid_max: null, table: [] }],
    });
    const second = await make({ name: 'Түлш', kind: 'fuel_level', sources: [{ param: 'fuel' }] });
    expect(second.position).toBe(1);
    expect((await app.post(path, o, { name: 'хүчдэл', kind: 'voltage', sources: [{ param: 'x' }] })).statusCode).toBe(409);
    expect((await app.patch(`${path}/${second.id}`, o, { name: 'ХҮЧДЭЛ' })).statusCode).toBe(409);

    const edited = await app.patch(`${path}/${s.id}`, o, { calibrations: [{ valid_min: 10 }] });
    expect(edited.json()).toMatchObject({ name: 'Хүчдэл', unit: 'В', calibrations: [{ valid_min: 10 }] });
    const list = (await app.get(path, user('viewer'))).json() as { data: SensorView[]; timezone: string };
    expect(list.data.map((x) => x.name)).toEqual(['Хүчдэл', 'Түлш']);
    expect(list.timezone).toBe(small.tenant.timezone);
    const series = await app.get(`${path}/${s.id}/series?${window}&points=10`, user('viewer'));
    expect(lasts(series.json() as SeriesView)).toEqual([28.2, 24]);

    expect((await app.delete(`${path}/${s.id}`, o)).statusCode).toBe(204);
    expect((await app.delete(`${path}/${s.id}`, o)).statusCode).toBe(404);
    const { rows } = await owner.query<{ action: string; object_name: string }>(
      `SELECT action, object_name FROM audit_log WHERE object_type = 'unit_sensor' AND object_id = $1 ORDER BY id`,
      [s.id],
    );
    expect(rows.map((r) => r.action)).toEqual(['create', 'update', 'delete']);
    expect(rows[0]?.object_name).toMatch(/ · Хүчдэл$/);
    const log = await app.get(`/v1/audit-log?object_type=unit_sensor&object_id=${s.id}`, o);
    expect(log.statusCode).toBe(200);
  });

  it('буруу утга 400, тооны хязгаар 409', async () => {
    const base = { name: 'x', kind: 'custom', sources: [{ param: 'p' }] };
    for (const bad of [
      { name: ' ' }, { kind: 'gas' }, { sources: [] }, { calibrations: [] }, { calibrations: [{ table: [{ x: 1, y: 1 }] }] }, { extra: 1 }, { unit: null },
    ]) {
      expect((await app.post(path, o, { ...base, ...bad })).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await app.patch(`${path}/00000000-0000-4000-8000-000000000000`, o, {})).statusCode).toBe(400);
    expect((await app.post(`${path}/preview`, o, { from: iso(0), to: iso(60 * 24 * 32), sources: base.sources, calibrations: [{}] })).statusCode).toBe(400);
    await clean();
    await Promise.all(Array.from({ length: 28 }, (_, i) => make({ name: `м${String(i)}` })));
    const race = await Promise.all(Array.from({ length: 4 }, (_, i) => app.post(path, o, { ...base, name: `н${String(i)}` })));
    expect(race.map((r) => r.statusCode).sort()).toEqual([201, 201, 409, 409]);
    await clean();
  });

  it('эрх: харагч уншина, засахгүй; санал зөвхөн тохируулах эрхтэйд', async () => {
    const v = user('viewer');
    const s = await make({});
    expect((await app.get(path, v)).statusCode).toBe(200);
    expect((await app.post(path, v, {})).statusCode).toBe(403);
    expect((await app.patch(`${path}/${s.id}`, v, { name: 'y' })).statusCode).toBe(403);
    expect((await app.delete(`${path}/${s.id}`, v)).statusCode).toBe(403);
    expect((await app.get(`${path}/suggestions`, v)).statusCode).toBe(403);
    expect((await app.post(`${path}/preview`, v, {})).statusCode).toBe(403);
  });

  it('санал: ирсэн параметр, хязгаар; ClickHouse унтарвал 503, тохиргоо ажилласаар', async () => {
    const r = (await app.get(`${path}/suggestions`, o)).json() as {
      last_message_at: string;
      params: { param: string; min: number; max: number }[];
      suggestions: { name: string; sources: { param: string }[] }[];
    };
    expect(r.last_message_at).toBe(iso(50));
    expect(r.params.find((p) => p.param === 'pwr_ext')).toMatchObject({ min: 2.1, max: 28.2 });
    expect(r.params.some((p) => p.param === 'tag')).toBe(false);
    expect(r.suggestions.find((s) => s.name === 'Тэжээлийн хүчдэл')?.sources.map((s) => s.param)).toEqual(['pwr_ext', 'io_66']);
    expect((await chDown.get(`${path}/suggestions`, o)).statusCode).toBe(503);
    expect((await chDown.get(path, o)).statusCode).toBe(200);
  });
});
