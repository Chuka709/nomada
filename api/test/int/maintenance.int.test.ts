// Засвар үйлчилгээ (M06, ADR-0053): явц, төлөв, хийсэн/буцаах, эрх, хуудаслалт, өдрийн хэрэглээ тооцох дараалал.
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import type { MaintenancePlan, MaintenanceRecord } from '../../src/units/maintenance.controller';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small] = buildSeed() as [TenantSeed, ...TenantSeed[]];
const user = (login: string) => {
  const u = small.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const o = user('owner');
const PREFIX = 'it-mnt-';
let owner: Pool;
let api: TestApp;

const day = async (n: number): Promise<string> =>
  (await owner.query<{ d: string }>(`SELECT ((now() AT TIME ZONE timezone)::date + $2::int)::text AS d FROM tenants WHERE id = $1`, [small.tenant.id, n]))
    .rows[0]?.d ?? '';
const newUnit = async (name: string): Promise<string> => {
  const r = await api.post('/v1/units', o, { name: `${PREFIX}${name}` });
  expect(r.statusCode).toBe(201);
  return (r.json() as { id: string }).id;
};
const list = async (q: string): Promise<MaintenancePlan[]> => {
  const r = await api.get(`/v1/maintenance?${q}`, o);
  expect(r.statusCode, JSON.stringify(r.json())).toBe(200);
  return (r.json() as { data: MaintenancePlan[] }).data;
};
const make = async (unit: string, body: object): Promise<MaintenancePlan> => {
  const r = await api.post('/v1/maintenance', o, { unit_ids: [unit], ...body });
  expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
  const made = (await list(`unit_id=${unit}`)).find((p) => p.name === (body as { name: string }).name);
  if (!made) throw new Error('төлөвлөгөө алга');
  return made;
};
/** `from`–`to` өдөр (өнөөдрөөс) бүрд ижил хэрэглээ. */
const usage = async (unit: string, from: number, to: number, km: number, hours: number | null): Promise<void> => {
  const days = [];
  for (let i = from; i <= to; i++) days.push({ day: await day(i), km, engine_ms: hours === null ? null : hours * 3_600_000 });
  await owner.query('SELECT app.save_unit_usage($1, $2, $3, $4, $5)', [small.tenant.id, unit, await day(from), await day(to), JSON.stringify(days)]);
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
}, 300_000);
const cleanup = () => owner.query(`DELETE FROM units WHERE name LIKE '${PREFIX}%'`);
beforeEach(cleanup);
afterAll(async () => {
  await cleanup();
  await api.close();
  await owner.end();
});

describe('засвар үйлчилгээ', () => {
  it('гүйлт, мото цаг, хугацааны аль түрүүлснээр төлөв гарна; хийсэн өдөр өөрөө орохгүй', async () => {
    const u = await newUnit('a');
    const plan = await make(u, { name: 'Тос', every_km: 1000, every_hours: 100, done_on: await day(-10) });
    expect(plan).toMatchObject({ state: 'ok', used_km: 0, pending: true, due_on: null, days_left: null });

    await usage(u, -10, -1, 95, 1);
    expect((await list(`unit_id=${u}`))[0]).toMatchObject({ state: 'ok', used_km: 855, used_hours: 9, pending: false, unknown_days: 0 });
    const url = `/v1/maintenance/${plan.id}`;
    expect((await api.patch(url, o, { extra_km: 45 })).json()).toMatchObject({ state: 'soon', used_km: 900, every_hours: 100 });
    expect((await api.patch(url, o, { extra_km: 145 })).json()).toMatchObject({ state: 'overdue', used_km: 1000 });
    expect((await api.patch(url, o, { every_km: null, extra_km: 0, extra_hours: 81 })).json()).toMatchObject({ state: 'soon', used_hours: 90 });
    expect((await api.patch(url, o, { every_km: null, every_hours: null })).statusCode).toBe(400);

    await usage(u, -3, -1, 95, null);
    expect((await list(`unit_id=${u}`))[0]).toMatchObject({ unknown_days: 3, used_hours: 87 });
  });

  it('сараар: 14 хоногийн өмнөөс дөхсөн, дуусах өдрөө хэтрээгүй', async () => {
    const u = await newUnit('b');
    const at = async (n: number) => {
      const r = await owner.query<{ d: string }>(`SELECT ($1::date - interval '1 month')::date::text AS d`, [await day(n)]);
      return r.rows[0]?.d;
    };
    const plan = await make(u, { name: 'Үзлэг', every_months: 1, done_on: await at(-3) });
    expect(plan).toMatchObject({ state: 'overdue', used_km: null, used_hours: null, pending: false });
    expect(plan.days_left).toBeLessThan(0);
    expect((await api.patch(`/v1/maintenance/${plan.id}`, o, { done_on: await day(0) })).json()).toMatchObject({ state: 'ok' });
  });

  it('хийсэн: түүхэнд бичигдэж, тооцоо шинээр эхэлнэ; тэмдэглэлийг устгавал сэргэнэ', async () => {
    const u = await newUnit('c');
    const plan = await make(u, { name: 'Тос', every_km: 1000, done_on: await day(-10), extra_km: 500 });
    await usage(u, -9, -1, 100, 2);
    const url = `/v1/maintenance/${plan.id}`;
    expect((await list(`unit_id=${u}`))[0]).toMatchObject({ state: 'overdue', used_km: 1400 });
    const on = await day(-4);
    const done = await api.post(`${url}/done`, o, { done_on: on, cost: 250_000, note: ' шүүлтүүртэй ' });
    expect(done.json()).toMatchObject({ state: 'ok', done_on: on, extra_km: 0, used_km: 300 });
    expect((await api.post(`${url}/done`, o, { done_on: on })).statusCode).toBe(409);
    expect((await api.post(`${url}/done`, o, { done_on: await day(1) })).statusCode).toBe(400);
    const records = (await api.get(`/v1/maintenance-records?unit_id=${u}`, o)).json() as { data: MaintenanceRecord[] };
    expect(records.data).toMatchObject([{ plan_id: plan.id, name: 'Тос', done_on: on, used_km: 1100, cost: 250_000, note: 'шүүлтүүртэй' }]);

    expect((await api.delete(`/v1/maintenance-records/${records.data[0]?.id ?? ''}`, o)).statusCode).toBe(204);
    expect((await list(`unit_id=${u}`))[0]).toMatchObject({ state: 'overdue', used_km: 1400, extra_km: 500 });

    // Төлөвлөгөөг устгасан ч түүх үлдэнэ.
    await api.post(`${url}/done`, o, { done_on: on });
    expect((await api.delete(url, o)).statusCode).toBe(204);
    expect(((await api.get(`/v1/maintenance-records?unit_id=${u}`, o)).json() as { data: MaintenanceRecord[] }).data).toMatchObject([{ plan_id: null, name: 'Тос' }]);
  });

  it('олон машинд нэмэх: ижил нэртэйг алгасна; харагдахгүй машин байвал юу ч нэмэхгүй', async () => {
    const [a, b] = [await newUnit('d'), await newUnit('e')];
    const body = { name: 'Тос', every_km: 5000, done_on: await day(0) };
    await make(a, body);
    expect((await api.post('/v1/maintenance', o, { ...body, name: 'тос', unit_ids: [a, b, b] })).json()).toEqual({ created: 1, skipped: 1 });
    const other = await make(b, { ...body, name: 'Дугуй' });
    expect((await api.patch(`/v1/maintenance/${other.id}`, o, { name: 'ТОС' })).statusCode).toBe(409);
    const bad = { ...body, name: 'Шүүлтүүр', unit_ids: [a, '019b0000-0000-7000-8000-00000000dead'] };
    expect((await api.post('/v1/maintenance', o, bad)).statusCode).toBe(404);
    expect(await list(`unit_id=${a}`)).toHaveLength(1);
  });

  it('хэтэрсэн нь эхэндээ, хуудаслалт давхардахгүй, хайлт, тоо', async () => {
    const u = await newUnit('f');
    for (const [i, on] of ['2020-01-01', '2021-01-01', '2022-01-01'].entries()) await make(u, { name: `хуучин ${String(i)}`, every_months: 12, done_on: on });
    await make(u, { name: 'шинэ', every_months: 12, done_on: await day(0) });
    const seen: string[] = [];
    let after = '';
    do {
      const r = (await api.get(`/v1/maintenance?unit_id=${u}&limit=1${after && `&after=${after}`}`, o)).json() as { data: MaintenancePlan[]; next_cursor: string | null };
      seen.push(...r.data.map((p) => p.name));
      after = r.next_cursor ?? '';
    } while (after && seen.length < 10);
    expect(seen).toEqual(['хуучин 0', 'хуучин 1', 'хуучин 2', 'шинэ']);
    expect(await list(`q=${encodeURIComponent(`${PREFIX}F ШИНЭ`)}`)).toHaveLength(1);
    expect((await api.get('/v1/maintenance?after=xx', o)).statusCode).toBe(400);
    expect(((await api.get('/v1/maintenance/summary', o)).json() as { overdue: number }).overdue).toBeGreaterThanOrEqual(3);
  });

  it('эрхгүй хүнд хаалттай', async () => {
    const v = user('viewer');
    for (const path of ['maintenance', 'maintenance/summary', `maintenance-records?unit_id=${small.tenant.id}`]) {
      expect((await api.get(`/v1/${path}`, v)).statusCode).toBe(403);
    }
    expect((await api.post('/v1/maintenance', v, {})).statusCode).toBe(403);
  });

  it('тооцох дараалал: сүүлийн 14 хоногоос эхэлж хойш нөхнө, дараа нь сүүлийн 7-г дахин', async () => {
    const u = await newUnit('g');
    await make(u, { name: 'Тос', every_km: 1000, done_on: await day(-31) });
    const others = (await owner.query<{ id: string }>('SELECT DISTINCT unit_id::text AS id FROM maintenance_plans WHERE unit_id <> $1', [u])).rows.map((r) => r.id);
    const next = async () =>
      (await owner.query<{ unit_id: string; from_day: string; to_day: string }>('SELECT * FROM app.unit_usage_due($1::uuid[])', [others])).rows[0];
    const steps: string[][] = [];
    for (let j = await next(); j && steps.length < 9; j = await next()) {
      steps.push([j.from_day, j.to_day]);
      await owner.query(`SELECT app.save_unit_usage($1, $2, $3, $4, '[]')`, [small.tenant.id, u, j.from_day, j.to_day]);
    }
    expect(steps).toEqual([[await day(-14), await day(-1)], [await day(-28), await day(-15)], [await day(-30), await day(-29)]]);
    await owner.query('UPDATE unit_usage_state SET to_day = to_day - 1 WHERE unit_id = $1', [u]);
    expect(await next()).toMatchObject({ from_day: await day(-8), to_day: await day(-1) });
  });
});
