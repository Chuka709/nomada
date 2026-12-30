// Суурилуулагчийн ажил (ADR-0023 §3–4): холбох, солих, салгах, шалгалт, зураг, дуусгах, дүн; эрхийн зааг.
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import type { InstallerJobView } from '../../src/install/install.controller';
import type { JobInvite, JobView } from '../../src/install/job-view';
import type { JobResult } from '../../src/install/result.controller';
import type { InstallerUnitView } from '../../src/install/work.controller';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp, type TestUser } from './helpers/app';
import { declaredRoutes } from './helpers/routes';
import { type FakeIdp, startFakeIdp } from './helpers/fake-idp';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const seeds = buildSeed();
const t = seeds.find((s) => s.groups.length > 2) as TenantSeed;
const other = seeds.find((s) => s.tenant.id !== t.tenant.id) as TenantSeed;
const user = (login: string, s = t) => {
  const u = s.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user('owner');
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const TYPE = { 'content-type': 'image/jpeg' };
const MODEL = 'teltonika-fmb920';

let api: TestApp;
let chDown: TestApp;
let owner: Pool;
let idp: FakeIdp;
let seq = 0;
/** Давтагдашгүй IMEI хэлбэрийн дугаар. */
const imei = () => `8612${String(Date.now()).slice(-8)}${String(100 + seq++)}`;

const phones = new Map<string, TestUser>();
/** Ажил үүсгээд `phone`-той суурилуулагчаар хүлээн авна. */
async function start(over: object = {}, phone = '99887766', as = boss): Promise<{ id: string; me: TestUser }> {
  const r = await api.post('/v1/installation-jobs', as, {
    installer_name: 'Бат', installer_phone: phone, unit_ids: [], expires_on: day(5), ...over,
  });
  expect(r.statusCode, r.rawPayload.toString()).toBe(201);
  const { job, invite } = r.json() as { job: JobView; invite: JobInvite };
  const known = phones.get(phone);
  if (known) {
    expect((await api.post('/v1/install/jobs/accept', known, { token: invite.token })).statusCode).toBe(204);
    return { id: job.id, me: known };
  }
  expect((await api.post('/v1/installer-activation', undefined, { token: invite.token, pin: '482917' })).statusCode).toBe(200);
  const u = [...idp.users.values()].find((x) => x.username === phone);
  if (!u) throw new Error('Keycloak-д алга');
  const me = { tenantId: '', idpSubject: u.id, installer: true } as TestUser;
  phones.set(phone, me);
  return { id: job.id, me };
}
async function newUnit(s = t): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO units (tenant_id, name, plate_number) VALUES ($1, $2, $2) RETURNING id::text AS id`,
    [s.tenant.id, `СУУ ${String(++seq)}`],
  );
  return rows[0]?.id ?? '';
}
const base = (job: string, unit: string) => `/v1/install/jobs/${job}/units/${unit}`;
const view = async (me: TestUser, job: string, unit: string): Promise<InstallerUnitView> => {
  const r = await api.get(base(job, unit), me);
  expect(r.statusCode, r.rawPayload.toString()).toBe(200);
  return r.json() as InstallerUnitView;
};
const bind = (me: TestUser, job: string, unit: string, body: object = {}) =>
  api.post(`${base(job, unit)}/device`, me, { device_identifier: imei(), model_id: MODEL, ...body });
const photo = (me: TestUser, job: string, unit: string, id: string = randomUUID(), kind = 'placement') =>
  api.put(`${base(job, unit)}/photos/${id}?kind=${kind}`, me, JPEG, TYPE);
const finish = (me: TestUser, job: string, unit: string, note?: string) => api.post(`${base(job, unit)}/finish`, me, { note });
const result = async (job: string): Promise<JobResult> =>
  (await api.get(`/v1/installation-jobs/${job}/result`, boss)).json() as JobResult;

interface Msg { device: number; server?: number; fix?: boolean; sats?: number; ign?: boolean | null; volts?: number }
async function send(unit: string, rows: Msg[], tenant = t.tenant.id): Promise<void> {
  const ts = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
  const values = rows.map((m, i) =>
    `('${tenant}', '${unit}', '${ts(m.device)}', '${ts(m.server ?? m.device)}', 'ok', 'teltonika', '${randomUUID()}', 0, ${String(++seq + i)}, true,
      47.9, 106.9, ${String(m.sats ?? 12)}, 0, 0, ${String(m.fix ?? true)}, '${(m.fix ?? true) ? 'OK' : 'NO_FIX'}',
      ${m.ign == null ? 'NULL' : String(m.ign)}, ${m.volts === undefined ? '{}' : `{'power': ${String(m.volts)}}`}, {}, {})`);
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST',
    body: `INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id,
      record_index, dedupe_hash, has_position, latitude, longitude, satellites, speed_kmh, course_deg, valid, quality, ignition,
      params_float, params_int, params_str) VALUES ${values.join(',')}`,
    headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(await res.text());
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  idp = await startFakeIdp('installer');
  api = await startApp(idp.env);
  chDown = await startApp({ ...idp.env, CLICKHOUSE_URL: 'http://127.0.0.1:1' });
}, 300_000);
const clean = async () => {
  await owner.query('DELETE FROM installation_jobs');
  await owner.query('DELETE FROM app.installers');
  await owner.query(`DELETE FROM devices WHERE unit_id IN (SELECT id FROM units WHERE name LIKE 'СУУ %')`);
  await owner.query(`DELETE FROM units WHERE name LIKE 'СУУ %'`);
  await owner.query(`UPDATE tenants SET unit_limit = $2 WHERE id = $1`, [t.tenant.id, t.tenant.unitLimit]);
};
beforeEach(async () => {
  await clean();
  idp.users.clear();
  phones.clear();
});
afterAll(async () => {
  await clean();
  await api.close();
  await chDown.close();
  await idp.close();
  await owner.end();
});

describe('холбох', () => {
  it('холбох → шалгах → зураг → дуусгах → менежер дүнг харна', async () => {
    const unit = await newUnit();
    const { id, me } = await start({ unit_ids: [unit] });
    expect(await view(me, id, unit)).toMatchObject({ device: null, checks: null, photos: [], finished_at: null });
    expect((await finish(me, id, unit)).json()).toMatchObject({ code: 'no_device' });

    const guide = await api.get(`/v1/install/models/${MODEL}/setup`, me);
    expect(guide.statusCode, guide.rawPayload.toString()).toBe(200);
    expect(guide.json()).toMatchObject({ server: { port: 5027 }, leading_spaces: 2 });
    expect((await api.get('/v1/install/models/no-such/setup', me)).statusCode).toBe(404);
    expect((await api.get(`/v1/install/models/${MODEL}/setup`, boss)).statusCode).toBe(403);

    const serial = imei();
    const bound = await bind(me, id, unit, { device_identifier: serial, sim_phone: '9911-2233' });
    expect(bound.statusCode, bound.rawPayload.toString()).toBe(200);
    const v = bound.json() as InstallerUnitView;
    expect(v.device).toMatchObject({ identifier: serial, model: 'FMB920', model_id: 'teltonika-fmb920', mine: true, sim_phone: '99112233', replaced: null });
    expect(v.checks).toMatchObject({ connection: { status: 'waiting' }, complete: false });

    // Хариу нь алдагдсан хүсэлтийн давталт.
    expect((await bind(me, id, unit, { device_identifier: serial })).json()).toMatchObject({ device: { id: v.device?.id } });
    const since = Date.parse(v.checks?.since ?? '');
    // Өөр машинд байхдаа хуримтлуулсан бичлэг: холболт болсон ч байршил, асаалтыг давуулахгүй.
    await send(unit, [{ device: since - 3_600_000, server: since + 1000, ign: true }, { device: since - 3_500_000, server: since + 1000, ign: false }]);
    expect((await view(me, id, unit)).checks).toMatchObject({
      connection: { status: 'ok', messages: 2 }, gps: { status: 'waiting' }, ignition: { status: 'waiting', seen_on: false, seen_off: false },
    });
    await send(unit, [{ device: since + 2000, ign: true, sats: 255, volts: 28.4 }]);
    expect((await view(me, id, unit)).checks).toMatchObject({
      gps: { status: 'ok', satellites: null, position: { lat: 47.9, lon: 106.9 } },
      ignition: { status: 'waiting', seen_on: true, seen_off: false, now: true }, power: { status: 'ok', volts: 28.4 }, complete: false,
    });
    await send(unit, [{ device: since + 3000, ign: false, sats: 11 }]);
    expect((await view(me, id, unit)).checks).toMatchObject({ gps: { satellites: 11 }, ignition: { status: 'ok', now: false }, complete: true });

    expect((await finish(me, id, unit)).json()).toMatchObject({ code: 'photo_required' });
    const p = randomUUID();
    expect((await photo(me, id, unit, p)).statusCode).toBe(204);
    expect((await photo(me, id, unit, p)).statusCode).toBe(204);
    const done = await finish(me, id, unit);
    expect(done.statusCode, done.rawPayload.toString()).toBe(200);
    expect((done.json() as InstallerUnitView).finished_at).not.toBeNull();
    const [mine] = ((await api.get('/v1/install/jobs', me)).json() as { data: InstallerJobView[] }).data;
    expect(mine?.units[0]?.state).toBe('finished');

    const r = await result(id);
    expect(r.job).toMatchObject({ status: 'accepted', finished_units: 1 });
    expect(r.units).toHaveLength(1);
    expect(r.units[0]).toMatchObject({ id: unit, added: false, checks: { complete: true }, device: { identifier: serial, removed_at: null }, photos: [{ id: p, kind: 'placement' }] });
    expect(r.events.map((e) => [e.kind, e.phone])).toEqual([['unit_finished', '99887766'], ['device_installed', '99887766']]);
    const file = await api.get(`/v1/installation-jobs/${id}/photos/${p}`, boss);
    expect(file.rawPayload.equals(JPEG)).toBe(true);
    expect((await api.get(`${base(id, unit)}/photos/${p}`, me)).rawPayload.equals(JPEG)).toBe(true);
  });

  it('солих: байгаа төхөөрөмжийг нэрлэж баталсан үед л', async () => {
    const unit = await newUnit();
    const old = imei();
    await owner.query(
      `INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, model, sim_phone) VALUES ($1, $2, $3, 'gt06', 'GT06N', '88001122')`,
      [t.tenant.id, unit, old],
    );
    const { id, me } = await start({ unit_ids: [unit] });
    const before = await view(me, id, unit);
    // Өмнөх төхөөрөмжийн SIM, байршил харагдахгүй.
    expect(before).toMatchObject({ device: { identifier: old, model: 'GT06N', mine: false, sim_phone: null }, checks: null });
    expect((await api.post(`${base(id, unit)}/device/remove`, me)).json()).toMatchObject({ code: 'not_mine' });
    expect((await bind(me, id, unit)).json()).toMatchObject({ code: 'device_changed' });
    const r = await bind(me, id, unit, { replaces: before.device?.id });
    expect(r.json()).toMatchObject({ device: { mine: true, replaced: { identifier: old, model: 'GT06N' } } });
    const { rows } = await owner.query('SELECT 1 FROM devices WHERE unit_id = $1 AND removed_at IS NULL', [unit]);
    expect(rows).toHaveLength(1);
    // Буруу холбосноо салгана; дүн, шалгалт алга болно.
    expect((await api.post(`${base(id, unit)}/device/remove`, me)).json()).toMatchObject({ device: null, checks: null });
    expect((await result(id)).units[0]?.device?.removed_at).not.toBeNull();
  });

  it('давхар дугаар: энэ ажлынхыг нэрлэнэ, бусдынхыг задруулахгүй', async () => {
    const [a, b, far] = [await newUnit(), await newUnit(), await newUnit(other)];
    const { id, me } = await start({ unit_ids: [a, b] });
    const serial = imei();
    expect((await bind(me, id, a, { device_identifier: serial })).statusCode).toBe(200);
    const same = (await bind(me, id, b, { device_identifier: serial })).json() as { code: string; message?: string; detail?: string };
    expect(same.code).toBe('device_in_job');
    const taken = imei();
    await owner.query(`INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol) VALUES ($1, $2, $3, 'gt06')`, [other.tenant.id, far, taken]);
    const r = await bind(me, id, b, { device_identifier: taken });
    expect(r.json()).toMatchObject({ code: 'device_taken' });
    expect(r.rawPayload.toString()).not.toContain(other.tenant.name);
    expect((await view(me, id, b)).device).toBeNull();
    for (const bad of [{ device_identifier: 'a b' }, { model_id: 'nope-nope' }, { sim_phone: 'x' }, { extra: 1 }]) {
      expect((await bind(me, id, b, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
  });

  it('асаалтын утасгүй гэж батлахад машины тохиргоо өөрчлөгдөнө', async () => {
    const unit = await newUnit();
    const { id, me } = await start({ unit_ids: [unit] });
    const set = (wired: boolean) => api.post(`${base(id, unit)}/ignition`, me, { wired });
    expect((await set(false)).json()).toMatchObject({ code: 'not_mine' });
    await bind(me, id, unit);
    expect((await set(false)).json()).toMatchObject({ checks: { ignition: { status: 'not_wired' } } });
    const { rows } = await owner.query('SELECT ignition_sensor AS s FROM units WHERE id = $1', [unit]);
    expect(rows).toEqual([{ s: 'none' }]);
    expect((await set(true)).json()).toMatchObject({ checks: { ignition: { status: 'waiting' } } });
  });
});

describe('дуусгах', () => {
  it('дутуу шалгалт, дуусаагүй машин тайлбар шаардана; ажил хаагдмагц эрх үгүй', async () => {
    const [a, b] = [await newUnit(), await newUnit()];
    const { id, me } = await start({ unit_ids: [a, b] });
    await bind(me, id, a);
    await photo(me, id, a);
    expect((await finish(me, id, a)).json()).toMatchObject({ code: 'note_required' });
    expect((await finish(me, id, a, '  ')).json()).toMatchObject({ code: 'note_required' });
    expect((await finish(me, id, a, 'Гараашид сүлжээгүй')).statusCode).toBe(200);
    // Дараа нь солиход дүн хүчингүй болж дахин дуусгана.
    const v = await view(me, id, a);
    await bind(me, id, a, { replaces: v.device?.id });
    expect((await view(me, id, a)).finished_at).toBeNull();
    expect((await finish(me, id, a, 'Дахин')).statusCode).toBe(200);

    const end = (note?: string) => api.post(`/v1/install/jobs/${id}/finish`, me, { note });
    expect((await end()).json()).toMatchObject({ code: 'note_required' });
    expect((await end('Хоёр дахь машин ирээгүй')).statusCode).toBe(204);
    for (const r of [await api.get(base(id, a), me), await bind(me, id, b), await photo(me, id, a), await end('x')]) expect(r.statusCode).toBe(404);
    expect(((await api.get('/v1/install/jobs', me)).json() as { data: unknown[] }).data).toEqual([]);
    const r = await result(id);
    expect(r.job).toMatchObject({ status: 'done', result_note: 'Хоёр дахь машин ирээгүй', finished_units: 1 });
    expect(r.events[0]).toMatchObject({ kind: 'job_finished', unit: null, detail: { unfinished: 1 } });
  });

  it('ClickHouse унтарсан: холболт, зураг хадгалагдана, шалгалт null, дуусгах 503', async () => {
    const unit = await newUnit();
    const { id, me } = await start({ unit_ids: [unit] });
    await bind(me, id, unit);
    const down = await chDown.get(base(id, unit), me);
    expect(down.statusCode).toBe(200);
    expect(down.json()).toMatchObject({ device: { mine: true }, checks: null });
    await photo(me, id, unit);
    expect((await chDown.post(`${base(id, unit)}/finish`, me, { note: 'x' })).statusCode).toBe(503);
    expect((await view(me, id, unit)).device?.mine).toBe(true);
  });
});

describe('зураг', () => {
  it('төрөл, хэмжээ, тоо, устгах', async () => {
    const unit = await newUnit();
    const { id, me } = await start({ unit_ids: [unit] });
    expect((await photo(me, id, unit, randomUUID(), 'selfie')).statusCode).toBe(400);
    expect((await api.put(`${base(id, unit)}/photos/${randomUUID()}?kind=plate`, me, Buffer.from('<svg/>'), TYPE)).statusCode).toBe(400);
    const p = randomUUID();
    for (const x of [p, ...Array.from({ length: 9 }, () => randomUUID())]) expect((await photo(me, id, unit, x, 'wiring')).statusCode).toBe(204);
    expect((await photo(me, id, unit)).json()).toMatchObject({ code: 'photo_limit' });
    expect((await api.post(`${base(id, unit)}/photos/${p}/remove`, me)).statusCode).toBe(204);
    expect((await api.get(`${base(id, unit)}/photos/${p}`, me)).statusCode).toBe(404);
    expect((await view(me, id, unit)).photos).toHaveLength(9);
  });
});

describe('шинэ машин', () => {
  it('зөвшөөрсөн тоо, давхар дугаар, байгууллагын хязгаар', async () => {
    const { id, me } = await start({ new_unit_limit: 2 });
    const add = (plate_number: string) => api.post(`/v1/install/jobs/${id}/units`, me, { plate_number, type: 'truck' });
    const first = await add('СУУ 9001');
    expect(first.statusCode, first.rawPayload.toString()).toBe(201);
    expect(await view(me, id, (first.json() as { id: string }).id)).toMatchObject({ name: 'СУУ 9001', type: 'truck' });
    expect((await add('суу-9001')).json()).toMatchObject({ code: 'plate_exists' });
    await owner.query(`UPDATE tenants SET unit_limit = (SELECT count(*) FROM units WHERE tenant_id = $1 AND status <> 'deleted') WHERE id = $1`, [t.tenant.id]);
    expect((await add('СУУ 9002')).json()).toMatchObject({ code: 'unit_limit' });
    await owner.query(`UPDATE tenants SET unit_limit = unit_limit + 5 WHERE id = $1`, [t.tenant.id]);
    expect((await add('СУУ 9002')).statusCode).toBe(201);
    expect((await add('СУУ 9003')).json()).toMatchObject({ code: 'new_unit_limit' });
    expect((await result(id)).units.map((u) => u.added)).toEqual([true, true]);
  });
});

describe('эрхийн зааг', () => {
  it('өөр суурилуулагч, өөр ажлын машин, өөр байгууллага', async () => {
    const [a, b] = [await newUnit(), await newUnit()];
    const one = await start({ unit_ids: [a] });
    const two = await start({ unit_ids: [b] }, '88112233');
    const p = randomUUID();
    await photo(one.me, one.id, a, p);
    for (const r of [
      await api.get(base(one.id, a), two.me),
      await api.get(base(two.id, a), two.me),
      await bind(two.me, two.id, a),
      await photo(two.me, one.id, a),
      await finish(two.me, one.id, a, 'x'),
      await api.get(`${base(one.id, a)}/photos/${p}`, two.me),
      await api.post(`${base(one.id, a)}/photos/${p}/remove`, two.me),
      await api.post(`${base(one.id, a)}/device/remove`, two.me, {}),
      await api.post(`${base(one.id, a)}/ignition`, two.me, { wired: true }),
      await api.post(`/v1/install/jobs/${one.id}/finish`, two.me, { note: 'x' }),
      await api.post(`/v1/install/jobs/${one.id}/units`, two.me, { plate_number: 'СУУ 1' }),
    ]) expect(r.statusCode).toBe(404);
    expect((await api.get(`${base(one.id, a)}/photos/${p}`, one.me)).statusCode, 'өөр хүн устгаагүй').toBe(200);
    // Ажлын ID авдаг шинэ зам нэмбэл дээрх жагсаалтад оруулна.
    const refused = new Set(api.trace.filter((c) => c.sub === two.me.idpSubject && c.status === 404).map((c) => c.route));
    const routes = declaredRoutes().map((r) => `${r.method} ${r.path}`).filter((r) => r.includes('/v1/install/jobs/:job_id'));
    expect(routes.length).toBeGreaterThan(5);
    expect(routes.filter((r) => !refused.has(r))).toEqual([]);
    expect((await photo(two.me, two.id, b, p)).json()).toMatchObject({ code: 'photo_taken' });

    const rival = user('owner', other);
    expect((await api.get(`/v1/installation-jobs/${one.id}/result`, rival)).statusCode).toBe(404);
    expect((await api.get(`/v1/installation-jobs/${one.id}/photos/${p}`, rival)).statusCode).toBe(404);
    expect((await api.get(`/v1/installation-jobs/${two.id}/photos/${p}`, boss)).statusCode).toBe(404);
    expect((await api.get(`/v1/installation-jobs/${one.id}/result`, user('viewer'))).statusCode).toBe(403);
    expect((await api.get(base(one.id, a), boss)).statusCode).toBe(403);
  });
});
