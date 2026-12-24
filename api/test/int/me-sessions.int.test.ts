// Нэвтэрсэн төхөөрөмж (M09): жагсаалт, гаргах, токен шууд хүчингүй, push зогсох, бусдын session-д хүрэхгүй.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';
import { type FakeIdp, startFakeIdp } from './helpers/fake-idp';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const seeds = buildSeed();
const t = seeds.find((s) => s.groups.length > 2) as TenantSeed;
const seedUser = (seed: TenantSeed, login: string) => {
  const u = seed.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = seedUser(t, 'owner');
const viewer = seedUser(t, 'dispatcher');
const PC = 'session-computer-1';
const PHONE = 'session-phone-0001';
const CAFE = 'session-internet-cafe';
const THEIRS = 'session-of-dispatcher';
const at = (sid: string, u = boss) => ({ ...u, sid });
const URL = '/v1/me/sessions';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

let api: TestApp;
let owner: Pool;
let idp: FakeIdp;
let hub: Server;
const kicked: unknown[] = [];

const ids = async (sid = PC) => {
  const r = await api.get(URL, at(sid));
  expect(r.statusCode, r.rawPayload.toString()).toBe(200);
  return (r.json() as { data: { id: string }[] }).data.map((s) => s.id);
};
const push = (sid: string | null, name: string, user = boss.id) =>
  owner.query(
    `INSERT INTO user_push_devices (tenant_id, user_id, endpoint, p256dh, auth, session_id)
     VALUES ($1, $2, $3, decode(repeat('04', 65), 'hex'), decode(repeat('01', 16), 'hex'), $4)`,
    [t.tenant.id, user, `https://fcm.googleapis.com/${name}`, sid],
  );
const pushes = async () =>
  (await owner.query<{ e: string }>(`SELECT replace(endpoint, 'https://fcm.googleapis.com/', '') AS e FROM user_push_devices ORDER BY 1`)).rows.map((r) => r.e);

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  idp = await startFakeIdp('user');
  hub = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      kicked.push(JSON.parse(raw));
      res.setHeader('content-type', 'application/json').end('{"result":{}}');
    });
  });
  await new Promise<void>((resolve) => hub.listen(0, '127.0.0.1', resolve));
  api = await startApp({
    ...idp.env,
    CENTRIFUGO_API_URL: `http://127.0.0.1:${String((hub.address() as AddressInfo).port)}`,
    CENTRIFUGO_API_KEY: 'int_test_hub_key',
  });
}, 60_000);
afterAll(async () => {
  await api.close();
  await idp.close();
  await new Promise((r) => hub.close(r));
  await owner.end();
});
beforeEach(() => {
  const open = (id: string, sub: string, lastAccess: number) =>
    idp.sessions.set(id, { id, userId: sub, ipAddress: '203.0.113.7', start: 1_798_000_000_000, lastAccess });
  open(CAFE, boss.idpSubject, 1_798_000_100_000);
  open(PHONE, boss.idpSubject, 1_798_000_300_000);
  open(PC, boss.idpSubject, 1_798_000_200_000);
  open(THEIRS, viewer.idpSubject, 1_798_000_200_000);
});
afterEach(async () => {
  idp.down = false;
  idp.sessions.clear();
  kicked.length = 0;
  await owner.query('DELETE FROM user_push_devices');
  await owner.query('DELETE FROM user_sessions');
});

describe('нэвтэрсэн төхөөрөмж', () => {
  it('жагсаалт: одоогийнх эхэнд, хөтчийн нэртэй, зөвхөн өөрийнх', async () => {
    expect((await api.put(`${URL}/current`, at(PC), { user_agent: CHROME })).statusCode).toBe(204);
    await push(PHONE, 'phone');
    await push(PC, 'pc');
    await push(THEIRS, 'theirs', viewer.id);
    const body = (await api.get(URL, at(PC))).json() as { data: object[]; other_push_devices: number };
    expect(body.other_push_devices).toBe(1);
    expect(body.data).toHaveLength(3);
    expect(body.data[0]).toEqual({
      id: PC,
      current: true,
      browser: 'Chrome',
      os: 'Windows',
      mobile: false,
      ip: '203.0.113.7',
      started_at: new Date(1_798_000_000_000).toISOString(),
      last_seen_at: new Date(1_798_000_200_000).toISOString(),
    });
    expect(body.data[1]).toMatchObject({ id: PHONE, current: false, browser: null, os: null });
    expect(await ids()).toEqual([PC, PHONE, CAFE]);
    expect((await api.get('/v1/me', at(PC))).json()).toMatchObject({ session_id: PC });
  });

  it('нэгийг гаргах: токен нь шууд хүчингүй, push нь зогсоно, бусад нь хэвээр', async () => {
    await push(CAFE, 'cafe');
    await push(PHONE, 'phone');
    expect((await api.get('/v1/me', at(CAFE))).statusCode).toBe(200);
    expect((await api.delete(`${URL}/${CAFE}`, at(PC))).statusCode).toBe(204);
    expect((await api.get('/v1/me', at(CAFE))).statusCode).toBe(401);
    expect((await api.post('/v1/realtime/token', at(CAFE), {})).statusCode).toBe(401);
    expect((await api.get('/v1/me', at(PHONE))).statusCode).toBe(200);
    expect(idp.sessions.has(CAFE)).toBe(false);
    expect(await ids()).toEqual([PC, PHONE]);
    expect(await pushes()).toEqual(['phone']);
    expect(kicked).toEqual([{ user: boss.id, disconnect: { code: 4500, reason: 'renew token' } }]);
    expect((await api.delete(`${URL}/${CAFE}`, at(PC))).statusCode, 'аль хэдийн гарсан').toBe(404);
  });

  it('бусад бүх: одоогийнх үлдэнэ, session-гүй хуучин push ч зогсоно', async () => {
    await push(PC, 'pc');
    await push(null, 'old');
    await push('session-expired-long-ago', 'expired');
    await push(THEIRS, 'theirs', viewer.id);
    expect((await api.delete(URL, at(PC))).statusCode).toBe(204);
    expect(await ids()).toEqual([PC]);
    expect(await pushes()).toEqual(['pc', 'theirs']);
    for (const sid of [CAFE, PHONE]) expect((await api.get('/v1/me', at(sid))).statusCode).toBe(401);
    expect((await api.get('/v1/me', at(THEIRS, viewer))).statusCode).toBe(200);
    expect(idp.sessions.has(THEIRS)).toBe(true);
  });

  it('бусдын session 404, одоогийнх ба session-гүй токен 409, буруу бие 400', async () => {
    expect((await api.delete(`${URL}/${THEIRS}`, at(PC))).statusCode).toBe(404);
    expect(idp.sessions.has(THEIRS)).toBe(true);
    expect((await api.get('/v1/me', at(THEIRS, viewer))).statusCode).toBe(200);
    expect((await api.delete(`${URL}/${PC}`, at(PC))).statusCode).toBe(409);
    expect((await api.delete(URL, boss)).statusCode).toBe(409);
    expect((await api.put(`${URL}/current`, boss, { user_agent: CHROME })).statusCode).toBe(409);
    expect((await api.put(`${URL}/current`, at(PC), {})).statusCode).toBe(400);
    expect((await owner.query('SELECT 1 FROM user_sessions')).rowCount).toBe(0);
  });

  it('Keycloak унасан: 503, юу ч өөрчлөгдөхгүй', async () => {
    idp.down = true;
    expect((await api.get(URL, at(PC))).statusCode).toBe(503);
    expect((await api.delete(`${URL}/${CAFE}`, at(PC))).statusCode).toBe(503);
    expect((await api.get('/v1/me', at(CAFE))).statusCode).toBe(200);
  });

  it('хуучин мөр цэвэрлэгдэнэ, саяхан цуцалсан тэмдэг үлдэнэ', async () => {
    await owner.query(
      `INSERT INTO user_sessions (tenant_id, user_id, session_id, created_at, revoked_at)
       VALUES ($1, $2, 'old-session', now() - interval '91 days', NULL), ($1, $2, 'revoked-old', now(), now() - interval '2 days'),
              ($1, $2, 'revoked-new', now(), now())`,
      [t.tenant.id, boss.id],
    );
    await api.put(`${URL}/current`, at(PC), { user_agent: CHROME });
    const { rows } = await owner.query<{ s: string }>('SELECT session_id AS s FROM user_sessions ORDER BY 1');
    expect(rows.map((r) => r.s)).toEqual(['revoked-new', PC]);
  });
});
