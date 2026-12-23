// Жолоочийн ажил (ADR-0022 §4–5): маршрут, үйлдэл, сүлжээгүй хожуу ирсэн хүргэлт, диспетчерийн шийдвэр, тусгаарлалт.
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { type ActionResult, type MyRoute, occurredAt } from '../../src/driver-app/my-work.controller';
import type { DriverActionView } from '../../src/orders/driver-actions.controller';
import type { OrderView } from '../../src/orders/orders.controller';
import type { ProofView } from '../../src/orders/proofs';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp, type TestUser } from './helpers/app';
import { type FakeIdp, startFakeIdp } from './helpers/fake-idp';
import { type FakeValhalla, fakeValhalla } from './helpers/valhalla';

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
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]);
const HOUR = 3_600_000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
type Detail = OrderView & { proofs: ProofView[]; events: { to_status: string | null; source: string; actor: string | null }[] };

let owner: Pool;
let api: TestApp;
let idp: FakeIdp;
let valhalla: FakeValhalla;
let units: string[] = [];
let one: { id: string; as: TestUser; unit: string };
let two: { id: string; as: TestUser; unit: string };
let stranger: TestUser;

const driver = async (phone: string, s: TenantSeed): Promise<{ id: string; as: TestUser }> => {
  const before = new Set(idp.users.keys());
  const as = user('owner', s);
  const { id } = (await api.post('/v1/drivers', as, { name: `Жолооч ${phone}`, phone })).json() as { id: string };
  const { token } = (await api.post(`/v1/drivers/${id}/app-access`, as)).json() as { token: string };
  expect((await api.post('/v1/driver-activation', undefined, { token, pin: '482917' })).statusCode).toBe(200);
  const sub = [...idp.users.keys()].find((k) => !before.has(k)) ?? '';
  return { id, as: { tenantId: s.tenant.id, idpSubject: sub, driver: true } };
};
// Оноолтыг өнгөрсөнд эхлүүлнэ: хожуу синкийн тестүүд хэдэн цагийн өмнөх үйлдэл илгээнэ.
const assign = async (id: string, unit: string): Promise<void> => {
  await owner.query('DELETE FROM driver_assignments WHERE tenant_id = $1 AND (driver_id = $2 OR unit_id = $3)', [t.tenant.id, id, unit]);
  await owner.query(`INSERT INTO driver_assignments (tenant_id, driver_id, unit_id, started_at) VALUES ($1, $2, $3, now() - interval '60 days')`, [t.tenant.id, id, unit]);
};
const order = async (n = 1): Promise<string[]> => {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = await api.post('/v1/orders', boss, { customer: 'Бат', phone: '99112233', dropoff: { address: `x${String(i)}`, location: { lat: 47.9, lon: 106.9 + i / 100 } } });
    out.push((r.json() as OrderView).id);
  }
  return out;
};
const plan = async (orders: string[], unit = one.unit, startAt = ago(3 * HOUR)): Promise<string> => {
  const stops = orders.map((id) => ({ orders: [{ order_id: id, action: 'dropoff' }] }));
  const r = await api.post('/v1/routes', boss, { unit_id: unit, start_at: startAt, stops });
  expect(r.statusCode, r.rawPayload.toString()).toBe(201);
  return (r.json() as { id: string }).id;
};
const send = (body: object, as = one.as) =>
  api.post('/v1/my/actions', as, { action_id: randomUUID(), occurred_at: ago(0), sent_at: ago(0), ...body });
const act = async (body: object, as = one.as): Promise<ActionResult> => {
  const r = await send(body, as);
  expect(r.statusCode, r.rawPayload.toString()).toBe(200);
  return r.json() as ActionResult;
};
const deliver = (id: string, rest: object = {}) => ({ kind: 'deliver', order_id: id, proof: { recipient: 'Туяа' }, ...rest });
const detail = async (id: string): Promise<Detail> => (await api.get(`/v1/orders/${id}`, boss)).json() as Detail;
const mine = async (as = one.as): Promise<MyRoute[]> => ((await api.get('/v1/my/routes', as)).json() as { data: MyRoute[] }).data;
const reviews = async (): Promise<DriverActionView[]> =>
  ((await api.get('/v1/driver-actions', boss)).json() as { data: DriverActionView[] }).data;
const resolve = (id: string, resolution: string, as = boss) => api.post(`/v1/driver-actions/${id}/resolve`, as, { resolution });
const cancel = (id: string, at: string) => api.post(`/v1/orders/${id}/status`, boss, { status: 'cancelled', occurred_at: at });
const put = (o: string, f: string, as = one.as, body: Buffer = JPEG) =>
  api.put(`/v1/my/orders/${o}/files/${f}`, as, body, { 'content-type': 'image/jpeg' });

const clean = async () => {
  for (const s of [t, other]) {
    for (const x of ['driver_actions', 'order_events', 'route_stop_orders', 'orders', 'routes', 'drivers']) {
      await owner.query(`DELETE FROM ${x} WHERE tenant_id = $1`, [s.tenant.id]);
    }
  }
  await owner.query(`DELETE FROM users WHERE kind = 'driver'`);
};
beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await clean();
  idp = await startFakeIdp();
  valhalla = await fakeValhalla();
  api = await startApp({ ...idp.env, VALHALLA_URL: valhalla.url });
  units = (await owner.query<{ id: string }>(`SELECT id::text AS id FROM units WHERE tenant_id = $1 AND status = 'active' ORDER BY id LIMIT 3`, [t.tenant.id])).rows.map((r) => r.id);
  one = { ...(await driver('88110001', t)), unit: units[0] ?? '' };
  two = { ...(await driver('88110002', t)), unit: units[1] ?? '' };
  stranger = (await driver('88110003', other)).as;
  await assign(one.id, one.unit);
  await assign(two.id, two.unit);
}, 300_000);
afterAll(async () => {
  await clean();
  await api.close();
  await idp.close();
  valhalla.close();
  await owner.end();
});

it('төхөөрөмжийн буруу цаг: зөрүүгээр нь засна, ирээдүйд гаргахгүй', () => {
  const now = Date.parse('2026-12-23T10:00:00Z');
  expect(occurredAt('2026-12-23T09:00:00Z', '2026-12-23T10:00:30Z', now)).toBe(Date.parse('2026-12-23T09:00:00Z'));
  expect(occurredAt('2020-01-01T00:00:00Z', '2020-01-01T01:00:00Z', now)).toBe(now - HOUR);
  expect(occurredAt('2026-12-23T12:00:00Z', '2026-12-23T12:00:00Z', now)).toBe(now);
  expect(occurredAt('2026-12-23T10:00:20Z', '2026-12-23T10:00:20Z', now)).toBe(now);
});

describe('ажлын жагсаалт', () => {
  it('зөвхөн одоогийн машины гурван өдөр', async () => {
    const [a, b, c, d] = (await order(4)) as [string, string, string, string];
    const today = await plan([a, b]);
    const theirs = await plan([c], two.unit);
    const old = await plan([d], one.unit, ago(4 * 24 * HOUR));
    const list = await mine();
    expect(list.map((r) => r.id)).toContain(today);
    expect(list.map((r) => r.id)).not.toContain(theirs);
    expect(list.map((r) => r.id)).not.toContain(old);
    const r = list.find((x) => x.id === today);
    expect(r?.stops.map((s) => s.orders[0]?.id)).toEqual([a, b]);
    expect(r?.stops[0]?.orders[0]).toMatchObject({ status: 'assigned', customer: 'Бат', phone: '99112233', action: 'dropoff', review: false });
    expect(await mine(stranger)).toEqual([]);
    expect((await api.get('/v1/my/routes', boss)).statusCode).toBe(403);
  });
});

describe('үйлдэл', () => {
  it('авах → гарах → ирэх → хүргэх → явах; давтахад нэг удаа', async () => {
    const [a, b] = (await order(2)) as [string, string];
    const id = await plan([a, b]);
    expect(await act({ kind: 'accept', route_id: id })).toEqual({ result: 'applied', problem: null });
    expect((await detail(a)).status).toBe('accepted');
    const stop = (await mine()).find((r) => r.id === id)?.stops[0]?.id;
    // Гараагүй байхад ирсэн гэж тэмдэглэхгүй.
    expect(await act({ kind: 'arrive', route_id: id, stop_id: stop })).toEqual({ result: 'skipped', problem: 'gone' });
    const left = ago(HOUR);
    expect((await act({ kind: 'start', route_id: id, occurred_at: left })).result).toBe('applied');
    expect((await mine()).find((r) => r.id === id)?.started_at).toBe(left);
    const came = ago(HOUR / 2);
    await act({ kind: 'arrive', route_id: id, stop_id: stop, occurred_at: came });
    await act({ kind: 'arrive', route_id: id, stop_id: stop });
    const file = randomUUID();
    expect((await put(a, file)).statusCode).toBe(204);
    expect((await put(a, file)).statusCode).toBe(204);
    expect((await put(b, file)).statusCode).toBe(409);
    const done = { action_id: randomUUID(), ...deliver(a, { proof: { recipient: 'Туяа', photos: [file], location: { lat: 47.9, lon: 106.9, accuracy_m: 5 } } }) };
    expect(await act(done)).toEqual({ result: 'applied', problem: null });
    expect(await act(done)).toEqual({ result: 'applied', problem: null });
    await act({ kind: 'depart', route_id: id, stop_id: stop });
    const o = await detail(a);
    expect(o.proofs).toHaveLength(1);
    expect(o.proofs[0]).toMatchObject({ recipient: 'Туяа', photos: [file], actor: 'Жолооч 88110001', far: false, location: { source: 'device' } });
    expect(o.events.filter((e) => e.to_status === 'delivered')).toMatchObject([{ source: 'device', actor: 'Жолооч 88110001' }]);
    const s = (await mine()).find((r) => r.id === id)?.stops[0];
    expect(s?.arrived_at).toBe(came);
    expect(s?.departed_at).not.toBeNull();
    expect(await act({ kind: 'fail', order_id: b, reason: 'absent' })).toMatchObject({ result: 'applied' });
    expect((await detail(b)).status).toBe('failed');
  });

  it('буруу хүсэлт', async () => {
    const [a] = (await order()) as [string];
    await plan([a]);
    for (const b of [deliver(a, { proof: {} }), { kind: 'fail', order_id: a }, { kind: 'fail', order_id: a, reason: 'other' }, { kind: 'cancel', order_id: a }, { kind: 'arrive', route_id: a }]) {
      expect((await send(b)).statusCode, JSON.stringify(b)).toBe(400);
    }
    // Файл нь ирээгүй бол юу ч бичигдэхгүй: дахин илгээж болно.
    const x = { action_id: randomUUID(), ...deliver(a, { proof: { photos: [randomUUID()] } }) };
    expect((await send(x)).statusCode).toBe(400);
    expect((await detail(a)).status).toBe('assigned');
    expect(await act({ ...x, proof: { recipient: 'Бат' } })).toMatchObject({ result: 'applied' });
  });

  it('өөр жолооч, өөр байгууллагад хаалттай', async () => {
    const [a, b] = (await order(2)) as [string, string];
    const id = await plan([a, b]);
    for (const as of [two.as, stranger]) {
      expect((await send(deliver(a), as)).statusCode).toBe(404);
      expect((await put(a, randomUUID(), as)).statusCode).toBe(404);
      expect(await act({ kind: 'start', route_id: id }, as)).toEqual({ result: 'skipped', problem: 'gone' });
    }
    expect((await detail(a)).status).toBe('assigned');
    const action_id = randomUUID();
    await act({ action_id, kind: 'accept', route_id: id });
    expect((await send({ action_id, kind: 'accept', route_id: id }, two.as)).statusCode).toBe(409);
    expect((await send({ kind: 'accept', route_id: id }, boss)).statusCode).toBe(403);
  });
});

describe('хожуу ирсэн хүргэлт', () => {
  it('цуцлахаас өмнө хүргэсэн нь хүчинтэй', async () => {
    const [a] = (await order()) as [string];
    await plan([a]);
    await cancel(a, ago(HOUR));
    expect(await act(deliver(a, { occurred_at: ago(2 * HOUR) }))).toEqual({ result: 'applied', problem: null });
    expect(await detail(a)).toMatchObject({ status: 'delivered', proofs: [{ recipient: 'Туяа' }] });
  });

  it('цуцалснаас хойш: диспетчер шийднэ, хүлээн авбал болсон цагаар нь', async () => {
    const [a] = (await order()) as [string];
    await plan([a]);
    await cancel(a, ago(2 * HOUR));
    const file = randomUUID();
    await put(a, file);
    const at = ago(HOUR);
    const x = { action_id: randomUUID(), ...deliver(a, { occurred_at: at, proof: { recipient: 'Туяа', photos: [file] } }) };
    expect(await act(x)).toEqual({ result: 'review', problem: 'status' });
    expect(await act(x)).toEqual({ result: 'review', problem: 'status' });
    expect((await detail(a)).status).toBe('cancelled');
    expect((await mine()).flatMap((r) => r.stops).flatMap((s) => s.orders).find((o) => o.id === a)?.review).toBe(true);
    const row = (await reviews()).find((r) => r.order.id === a);
    expect(row).toMatchObject({ kind: 'deliver', problem: 'status', recipient: 'Туяа', photos: [file], occurred_at: at, driver: { id: one.id }, order: { status: 'cancelled' } });
    // Шийдэх хүртэл файл цэвэрлэгээнд устахгүй.
    expect((await owner.query('SELECT attached FROM order_files WHERE id = $1', [file])).rows).toEqual([{ attached: true }]);
    expect((await resolve(x.action_id, 'applied', user('viewer'))).statusCode).toBe(403);
    expect((await resolve(x.action_id, 'applied', user('owner', other))).statusCode).toBe(404);
    expect((await resolve(x.action_id, 'applied')).statusCode).toBe(204);
    const o = await detail(a);
    expect(o).toMatchObject({ status: 'delivered', status_at: at, proofs: [{ recipient: 'Туяа', photos: [file], actor: 'Жолооч 88110001' }] });
    expect((await resolve(x.action_id, 'dismissed')).statusCode).toBe(409);
    expect((await reviews()).some((r) => r.order.id === a)).toBe(false);
  });

  it('хэрэгсэхгүй болговол захиалга хэвээр; цуцалсныг хүргэж чадаагүй нь асуудал биш', async () => {
    const [a] = (await order()) as [string];
    await plan([a]);
    await cancel(a, ago(2 * HOUR));
    expect(await act({ kind: 'fail', order_id: a, reason: 'absent' })).toEqual({ result: 'skipped', problem: 'status' });
    const x = { action_id: randomUUID(), ...deliver(a) };
    await act(x);
    expect((await resolve(x.action_id, 'dismissed')).statusCode).toBe(204);
    expect((await detail(a)).status).toBe('cancelled');
  });

  it('диспетчер хүргэсэн гэж тэмдэглэсэн: баталгаагүй бол нэмнэ, байвал шалгана', async () => {
    const [a, b] = (await order(2)) as [string, string];
    await plan([a, b]);
    await api.post(`/v1/orders/${a}/status`, boss, { status: 'delivered' });
    await api.post(`/v1/orders/${b}/status`, boss, { status: 'delivered', proof: { recipient: 'Диспетчер' } });
    expect((await act(deliver(a))).result).toBe('applied');
    expect((await detail(a)).proofs).toMatchObject([{ recipient: 'Туяа' }]);
    const x = { action_id: randomUUID(), ...deliver(b) };
    expect(await act(x)).toEqual({ result: 'review', problem: 'proof_exists' });
    expect((await resolve(x.action_id, 'applied')).statusCode).toBe(204);
    expect((await detail(b)).proofs.find((p) => p.current)).toMatchObject({ version: 2, recipient: 'Туяа' });
  });

  it('хүргэснээс хойш машин, захиалга шилжсэн ч хүчинтэй; шилжсэний дараах нь шалгагдана', async () => {
    const [a, b] = (await order(2)) as [string, string];
    await plan([a, b]);
    const x = await owner.query('UPDATE driver_assignments SET ended_at = now() - $2::interval WHERE driver_id = $1 AND ended_at IS NULL', [one.id, '1 hour']);
    expect(x.rowCount).toBe(1);
    expect(await mine()).toEqual([]);
    expect((await act(deliver(a, { occurred_at: ago(2 * HOUR) }))).result).toBe('applied');
    expect(await act(deliver(b))).toEqual({ result: 'review', problem: 'not_assigned' });
    await assign(one.id, one.unit);
    expect(await act({ kind: 'fail', order_id: b, reason: 'refused', occurred_at: ago(40 * 24 * HOUR) })).toEqual({ result: 'review', problem: 'too_old' });

    // Захиалга өөр машинд шилжсэн: жолооч шилжихээс өмнө хүргэсэн.
    const [c] = (await order()) as [string];
    const route = await plan([c]);
    const before = ago(0);
    expect((await api.delete(`/v1/routes/${route}`, boss)).statusCode).toBeLessThan(300);
    await plan([c], two.unit);
    expect((await act(deliver(c, { occurred_at: before, sent_at: ago(0) }))).result).toBe('applied');
  });
});
