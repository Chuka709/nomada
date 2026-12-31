// Хэрэглэгч, үүрэг (M09): урих, эрх олгох хязгаар, хоёр шатлалт, хаах, дахин илгээх, өөрийн үүрэг, анхны эзэн.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import type { RoleView } from '../../src/users/roles.controller';
import type { UserView } from '../../src/users/users.controller';
import { startApp, type TestApp } from './helpers/app';
import { type FakeIdp, type IdpUser, startFakeIdp } from './helpers/fake-idp';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
const seedUser = (login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = seedUser('owner');
const dispatcher = seedUser('dispatcher');

let api: TestApp;
let owner: Pool;
let idp: FakeIdp;
let hub: Server;
const kicked: unknown[] = [];
let roles: Record<string, string>;
let n = 0;

const detail = (r: { json(): unknown }) => (r.json() as { detail?: string }).detail;
const invite = async (body: object = {}, as = boss) => {
  n += 1;
  return api.post('/v1/users', as, { email: `U${String(n)}@Int.test `, display_name: `Хүн ${String(n)}`, role_id: roles['viewer'], group_ids: null, ...body });
};
const invited = async (body: object = {}): Promise<UserView> => {
  const r = await invite(body);
  expect(r.statusCode, r.rawPayload.toString()).toBe(201);
  expect(r.json()).toMatchObject({ email_sent: true });
  return (r.json() as { user: UserView }).user;
};
const account = (email: string): IdpUser => {
  const u = [...idp.users.values()].find((x) => x.username === email);
  if (!u) throw new Error(`Keycloak-д алга: ${email}`);
  return u;
};
/** Урилгаа хүлээж авсан хүн: анхны хүсэлт нь «сүүлд орсон»-ыг тэмдэглэнэ. */
const login = async (u: UserView) => {
  const who = { tenantId: t.tenant.id, idpSubject: account(u.email).id };
  expect((await api.get('/v1/me', who)).statusCode).toBe(200);
  return who;
};
const role = async (name: string, permissions: string[]): Promise<RoleView> => {
  const r = await api.post('/v1/roles', boss, { name, permissions });
  expect(r.statusCode, r.rawPayload.toString()).toBe(201);
  return r.json() as RoleView;
};
const again = (id: string) => owner.query('UPDATE users SET link_sent_at = NULL WHERE id = $1', [id]);

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  idp = await startFakeIdp('user');
  hub = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      kicked.push([req.url, req.headers['x-api-key'], JSON.parse(raw)]);
      res.setHeader('content-type', 'application/json').end('{"result":{}}');
    });
  });
  await new Promise<void>((resolve) => hub.listen(0, '127.0.0.1', resolve));
  api = await startApp({
    ...idp.env,
    CENTRIFUGO_API_URL: `http://127.0.0.1:${String((hub.address() as AddressInfo).port)}`,
    CENTRIFUGO_API_KEY: 'hub-key',
  });
  roles = Object.fromEntries(t.roles.map((r) => [r.builtin, r.id]));
}, 300_000);
afterEach(async () => {
  idp.down = false;
  idp.mailDown = false;
  idp.users.clear();
  await owner.query(`DELETE FROM users WHERE email LIKE '%@int.test'`);
  // Нэг санг бүх тест хуваана: бусад тестийн байгууллагын үүрэгт хүрэхгүй.
  await owner.query('DELETE FROM roles WHERE builtin IS NULL AND tenant_id = $1', [t.tenant.id]);
});
afterAll(async () => {
  await owner.query('UPDATE users SET last_seen_at = NULL');
  await api.close();
  await idp.close();
  hub.closeAllConnections();
  await new Promise((resolve) => hub.close(resolve));
  await owner.end();
});

describe('/v1/users', () => {
  it('урих → холбоос → нэвтрэх: төлөв, Keycloak-ийн бүртгэл, бүлгийн хязгаар', async () => {
    const u = await invited({ group_ids: [t.groups[0]?.id, t.groups[0]?.id] });
    expect(u).toMatchObject({ status: 'invited', editable: true, self: false, mfa_required: false, last_seen_at: null, groups: [{ id: t.groups[0]?.id }] });
    expect(u.email).toBe(`u${String(n)}@int.test`);
    expect(account(u.email)).toMatchObject({
      enabled: true,
      requiredActions: ['UPDATE_PASSWORD'],
      attributes: { tenant_id: [t.tenant.id], organization: [t.tenant.name] },
      links: [['UPDATE_PASSWORD']],
    });
    const who = await login(u);
    expect((await api.get('/v1/me', who)).json()).toMatchObject({ unit_access: 'groups', role: { builtin: 'viewer' } });
    const got = (await api.get(`/v1/users/${u.id}`, boss)).json() as UserView;
    expect(got).toMatchObject({ status: 'active', mfa: false });
    expect(got.last_seen_at).not.toBeNull();
    const list = ((await api.get('/v1/users', boss)).json() as { data: UserView[] }).data;
    expect(list.find((x) => x.self)?.email).toBe(boss.email);
    expect(list.map((x) => x.email)).toContain(u.email);
  });

  it('удирдах эрхтэйд ч хоёр шатлалт заавал биш: урих, эрх дээшлүүлэхэд шаардахгүй, гаргахгүй', async () => {
    const u = await invited({ role_id: roles['owner'] });
    expect(u.mfa_required).toBe(false);
    expect(account(u.email)).toMatchObject({ requiredActions: ['UPDATE_PASSWORD'], links: [['UPDATE_PASSWORD']] });

    const plain = await invited();
    account(plain.email).requiredActions = [];
    // Keycloak хариу өгөөгүй ч үүрэг солигдоно: түүнээс асуух зүйлгүй.
    idp.down = true;
    expect((await api.patch(`/v1/users/${plain.id}`, boss, { role_id: roles['owner'] })).statusCode).toBe(200);
    idp.down = false;
    expect(account(plain.email)).toMatchObject({ requiredActions: [], logouts: 0 });
  });

  it('давхардсан, буруу, өөр байгууллагын и-мэйл; буруу үүрэг, бүлэг', async () => {
    const u = await invited();
    expect((await invite({ email: u.email.toUpperCase() })).statusCode).toBe(409);
    expect((await invite({ email: 'x' })).statusCode).toBe(400);
    expect((await invite({ role_id: roles['driver'] })).statusCode).toBe(400);
    expect((await invite({ group_ids: ['00000000-0000-4000-8000-000000000001'] })).statusCode).toBe(400);
    expect((await invite({ role_id: roles['owner'], group_ids: [t.groups[0]?.id] })).statusCode).toBe(400);
    idp.users.set('other', { id: 'other', username: 'taken@int.test', enabled: true, attributes: { tenant_id: ['өөр'] }, logouts: 0, locked: false });
    expect((await invite({ email: 'taken@int.test' })).statusCode).toBe(409);
    expect(idp.users.has('other')).toBe(true);
    expect((await owner.query(`SELECT 1 FROM users WHERE email = 'taken@int.test'`)).rowCount).toBe(0);
  });

  it('Keycloak, имэйл унасан: хагас үлдээхгүй; дахин илгээхэд гүйцнэ', async () => {
    idp.down = true;
    expect((await invite({ email: 'down@int.test' })).statusCode).toBe(503);
    idp.down = false;
    expect((await owner.query(`SELECT 1 FROM users WHERE email = 'down@int.test'`)).rowCount).toBe(0);

    idp.mailDown = true;
    const r = (await invite({ email: 'mail@int.test' })).json() as { user: UserView; email_sent: boolean };
    expect(r).toMatchObject({ email_sent: false, user: { status: 'invited' } });
    const link = () => api.post(`/v1/users/${r.user.id}/send-link`, boss, {});
    expect((await link()).statusCode).toBe(503);
    idp.mailDown = false;
    expect((await link()).statusCode).toBe(204);
    // Нэг минутад нэг.
    expect((await link()).statusCode).toBe(429);
    expect(account('mail@int.test').links).toHaveLength(1);

    // Бүртгэл нь холбогдоогүй үлдсэн, эсвэл Keycloak-аас устсан бол шинээр үүсгэнэ.
    await owner.query('UPDATE users SET idp_subject = NULL, link_sent_at = NULL WHERE id = $1', [r.user.id]);
    const old = account('mail@int.test').id;
    expect((await link()).statusCode).toBe(204);
    expect(account('mail@int.test').id).not.toBe(old);
    idp.users.clear();
    await again(r.user.id);
    expect((await link()).statusCode).toBe(204);
    await login(r.user);
  });

  it('идэвхгүй болгоход тэр даруй хаагдаж, сэргээхэд нээгдэнэ', async () => {
    const u = await invited();
    const who = await login(u);
    const set = (status: string) => api.patch(`/v1/users/${u.id}`, boss, { status });
    expect((await set('disabled')).json()).toMatchObject({ status: 'disabled' });
    expect(account(u.email)).toMatchObject({ enabled: false, logouts: 1 });
    expect(kicked).toEqual([['/api/disconnect', 'hub-key', { user: u.id }]]);
    expect((await api.get('/v1/me', who)).statusCode).toBe(403);
    expect((await api.post(`/v1/users/${u.id}/send-link`, boss, {})).statusCode).toBe(409);
    expect((await set('active')).json()).toMatchObject({ status: 'active' });
    expect(account(u.email).enabled).toBe(true);
    expect((await api.get('/v1/me', who)).statusCode).toBe(200);
    // Keycloak унасан ч хаах нь ажиллана.
    idp.down = true;
    expect((await set('disabled')).statusCode).toBe(200);
    expect((await api.get('/v1/me', who)).statusCode).toBe(403);
  });

  it('ороогүй хүнийг хасна, орсныг хасахгүй', async () => {
    const [a, b] = [await invited(), await invited()];
    expect((await api.delete(`/v1/users/${a.id}`, boss)).statusCode).toBe(204);
    expect([...idp.users.values()].map((u) => u.username)).toEqual([b.email]);
    await login(b);
    expect((await api.delete(`/v1/users/${b.id}`, boss)).statusCode).toBe(409);
    expect((await api.delete(`/v1/users/${dispatcher.id}`, boss)).statusCode).toBe(409);
    // Ороогүй ч ажил оноосон.
    const c = await invited({ group_ids: [t.groups[0]?.id] });
    await owner.query(
      `INSERT INTO device_commands (tenant_id, unit_id, device_id, device_identifier, protocol, command, type, text, created_by, expires_at)
       SELECT d.tenant_id, d.unit_id, d.id, 'x', 'teltonika', 'getver', 'custom', 'getver', $2, now() + interval '1 hour'
         FROM devices d WHERE d.tenant_id = $1 AND d.unit_id IS NOT NULL LIMIT 1`,
      [t.tenant.id, c.id],
    );
    expect((await api.delete(`/v1/users/${c.id}`, boss)).statusCode).toBe(409);
    await owner.query('DELETE FROM device_commands WHERE created_by = $1', [c.id]);
    expect((await api.delete(`/v1/users/${c.id}`, boss)).statusCode).toBe(204);
  });

  it('утсаа гээсэн: апп салж, гарна; бодлогогүй бол дахин шаардахгүй', async () => {
    const u = await invited({ role_id: roles['owner'] });
    Object.assign(account(u.email), { otp: true, requiredActions: [] });
    expect((await api.get(`/v1/users/${u.id}`, boss)).json()).toMatchObject({ mfa: true });
    expect((await api.post(`/v1/users/${u.id}/reset-mfa`, boss, {})).statusCode).toBe(204);
    expect(account(u.email)).toMatchObject({ otp: false, logouts: 1, requiredActions: [] });
    idp.down = true;
    expect((await api.get(`/v1/users/${u.id}`, boss)).json()).toMatchObject({ mfa: null });
  });

  it('өглөөний товч мэдээ: анхнаасаа унтраалттай, админ асааж, цуцална; бүртгэгдэнэ', async () => {
    const u = await invited();
    expect(u.morning_brief).toBe(false);
    const who = await login(u);
    const set = async (v: unknown) => await api.patch(`/v1/users/${u.id}`, boss, { morning_brief: v });
    const at = async () => (await owner.query<{ at: Date | null }>('SELECT morning_brief_at AS at FROM users WHERE id = $1', [u.id])).rows[0]?.at;
    const mine = async () => ((await api.get('/v1/me/notifications', who)).json() as { morning_brief: boolean }).morning_brief;
    expect([await at(), await mine()]).toEqual([null, false]);
    expect((await set(true)).json()).toMatchObject({ morning_brief: true, status: 'active' });
    const first = await at();
    expect(first).toBeInstanceOf(Date);
    // Дахин асаах, өөр талбар засах нь асаасан мөчийг хөдөлгөхгүй.
    await set(true);
    expect((await api.patch(`/v1/users/${u.id}`, boss, { display_name: 'Нэр' })).json()).toMatchObject({ morning_brief: true });
    expect([await at(), await mine()]).toEqual([first, true]);
    expect((await set(false)).json()).toMatchObject({ morning_brief: false });
    expect((await set('yes')).statusCode).toBe(400);
    expect((await api.patch(`/v1/users/${u.id}`, dispatcher, { morning_brief: true })).statusCode).toBe(403);
    const log = await owner.query(`SELECT changes -> 'morning_brief' AS c FROM audit_log WHERE object_id = $1 AND changes ? 'morning_brief' AND action = 'update' ORDER BY id`, [u.id]);
    expect(log.rows).toEqual([{ c: { old: false, new: true } }, { c: { old: true, new: false } }]);
  });

  it('эрх: users.manage + бүх машин; өөрийгөө, илүү эрхтэйг өөрчлөхгүй, байхгүй эрхээ олгохгүй', async () => {
    expect((await api.get('/v1/users', dispatcher)).statusCode).toBe(403);
    expect((await invite({}, dispatcher)).statusCode).toBe(403);
    // Нэрээ л засна.
    const name = boss.displayName;
    expect((await api.patch(`/v1/users/${boss.id}`, boss, { display_name: 'Шинэ нэр' })).statusCode).toBe(200);
    expect((await api.patch(`/v1/users/${boss.id}`, boss, { display_name: name })).statusCode).toBe(200);
    // Өглөөний мэдээг өөртөө ч асааж болно; өөр зүйлтэй хамт биш.
    expect((await api.patch(`/v1/users/${boss.id}`, boss, { morning_brief: true })).json()).toMatchObject({ morning_brief: true });
    expect((await api.patch(`/v1/users/${boss.id}`, boss, { morning_brief: false, status: 'disabled' })).statusCode).toBe(403);
    expect((await api.patch(`/v1/users/${boss.id}`, boss, { morning_brief: false })).json()).toMatchObject({ morning_brief: false });
    expect((await api.patch(`/v1/users/${boss.id}`, boss, { status: 'disabled' })).statusCode).toBe(403);
    expect((await api.post(`/v1/users/${boss.id}/reset-mfa`, boss, {})).statusCode).toBe(403);

    const hr = await role('Хүний нөөц', ['users.manage', 'positions.view']);
    const who = await login(await invited({ role_id: hr.id }));
    const by = (r: Promise<{ statusCode: number }>) => r.then((x) => x.statusCode);
    expect(await by(api.patch(`/v1/users/${boss.id}`, who, { status: 'disabled' }))).toBe(403);
    expect(await by(api.patch(`/v1/users/${dispatcher.id}`, who, { status: 'disabled' }))).toBe(403);
    const devices = `/v1/users/${boss.id}/sessions`;
    expect(await by(api.get(devices, who))).toBe(403);
    expect(await by(api.delete(devices, who))).toBe(403);
    expect(await by(api.delete(`${devices}/x`, who))).toBe(403);
    const email = { email: 'hr@int.test', display_name: 'x', group_ids: null };
    expect(await by(api.post('/v1/users', who, { ...email, role_id: roles['owner'] }))).toBe(403);
    expect(await by(api.post('/v1/roles', who, { name: 'x', permissions: ['billing.manage'] }))).toBe(403);
    expect(await by(api.patch(`/v1/roles/${hr.id}`, who, { permissions: ['users.manage'] }))).toBe(403);
    expect(await by(api.post('/v1/users', who, { ...email, role_id: hr.id }))).toBe(201);
    const seen = ((await api.get('/v1/users', who)).json() as { data: UserView[] }).data;
    expect(seen.find((x) => x.id === boss.id)?.editable).toBe(false);
  });

  it('хоёр удирдагч бие биеэ зэрэг хааж чадахгүй: нэг нь үлдэнэ', async () => {
    const [a, b] = [await invited({ role_id: roles['owner'] }), await invited({ role_id: roles['owner'] })];
    const [x, y] = [await login(a), await login(b)];
    const r = await Promise.all([api.patch(`/v1/users/${b.id}`, x, { status: 'disabled' }), api.patch(`/v1/users/${a.id}`, y, { status: 'disabled' })]);
    expect(r.map((z) => z.statusCode).sort()).toEqual([200, 403]);
  });
});

describe('/v1/roles', () => {
  it('жагсаалт, үүсгэх, засах, устгах', async () => {
    const list = async () => ((await api.get('/v1/roles', boss)).json() as { data: RoleView[] }).data;
    expect((await list()).map((r) => r.builtin)).toEqual(['owner', 'fleet_manager', 'dispatcher', 'accountant', 'viewer']);
    expect((await list()).some((r) => r.editable)).toBe(false);
    const r = await role('Ээлжийн ахлах', ['history.view', 'positions.view', 'positions.view']);
    expect(r).toMatchObject({ builtin: null, users: 0, editable: true, permissions: ['history.view', 'positions.view'] });
    expect((await api.post('/v1/roles', boss, { name: 'Ээлжийн ахлах', permissions: ['history.view'] })).statusCode).toBe(409);
    expect((await api.post('/v1/roles', boss, { name: 'x', permissions: ['orders.perform'] })).statusCode).toBe(400);
    const who = await login(await invited({ role_id: r.id }));
    expect((await api.patch(`/v1/roles/${r.id}`, boss, { name: 'Ахлах', permissions: ['reports.view'] })).json()).toMatchObject({ name: 'Ахлах', users: 1, permissions: ['reports.view'] });
    expect((await api.get('/v1/me', who)).json()).toMatchObject({ permissions: ['reports.view'] });
    expect((await api.delete(`/v1/roles/${r.id}`, boss)).statusCode).toBe(409);
    await owner.query('UPDATE users SET role_id = $2 WHERE role_id = $1', [r.id, roles['viewer']]);
    expect((await api.delete(`/v1/roles/${r.id}`, boss)).statusCode).toBe(204);
    expect(detail(await api.patch(`/v1/roles/${roles['viewer'] ?? ''}`, boss, { name: 'x' }))).toContain('Анхны үүрг');
  });

  it('үүрэгт удирдах эрх нэмэхэд гишүүд нь гарахгүй, хоёр шатлалт шаардахгүй', async () => {
    const r = await role('Туслах', ['positions.view']);
    const u = await invited({ role_id: r.id });
    const res = await api.patch(`/v1/roles/${r.id}`, boss, { permissions: ['positions.view', 'users.manage'] });
    expect(res.json()).toMatchObject({ permissions: ['positions.view', 'users.manage'], mfa_required: false });
    expect(account(u.email)).toMatchObject({ requiredActions: ['UPDATE_PASSWORD'], logouts: 0 });
  });
});
