// Нэвтэрсэн төхөөрөмж (M09): жагсаалт, гаргах, токен шууд хүчингүй, push зогсох, бусдын session-д хүрэхгүй.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { startNotifier } from '../../src/notify/notifier';
import { loadNotifyEnv } from '../../src/notify/notify-env';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';
import { type FakeIdp, startFakeIdp } from './helpers/fake-idp';
import { fakeSmtp } from './helpers/fake-smtp';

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

const device = (c: string) => c.repeat(43);
const login = async (sid: string, id: string, u = boss) => {
  expect((await api.put(`${URL}/current`, at(sid, u), { user_agent: CHROME, device_id: id })).statusCode).toBe(204);
};
const setMail = async (enabled: boolean) => {
  expect((await api.put(`${URL}/mail`, at(PC), { enabled })).statusCode).toBe(204);
};
const queued = async () =>
  (await owner.query<{ s: string }>('SELECT session_id AS s FROM user_login_mails ORDER BY created_at, 1')).rows.map((r) => r.s);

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
  await owner.query('DELETE FROM user_devices');
  await owner.query('UPDATE users SET new_device_mail = false WHERE new_device_mail');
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

describe('ажилтны төхөөрөмж', () => {
  const theirs = `/v1/users/${viewer.id}/sessions`;
  const audit = async () =>
    (
      await owner.query<{ actor_name: string; object_name: string; names: string[] }>(
        `SELECT actor_name, object_name, ARRAY(SELECT x ->> 'name' FROM jsonb_array_elements(changes -> 'signed_out' -> 'removed') x ORDER BY 1) AS names
           FROM audit_log WHERE tenant_id = $1 AND changes ? 'signed_out' ORDER BY id`,
        [t.tenant.id],
      )
    ).rows;
  const clear = async () => {
    await owner.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_update');
    await owner.query(`DELETE FROM audit_log WHERE changes ? 'signed_out'`);
    await owner.query('ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_update');
  };
  beforeEach(clear);
  afterAll(clear);

  it('харах, нэгийг гаргах: токен шууд хүчингүй, push зогсоно, хэн гаргасан нь бүртгэгдэнэ', async () => {
    await login(THEIRS, device('v'), viewer);
    await push(THEIRS, 'theirs', viewer.id);
    await push(PC, 'mine');
    expect((await api.get(theirs, at(PC))).json()).toMatchObject({
      data: [{ id: THEIRS, current: false, browser: 'Chrome', os: 'Windows', ip: '203.0.113.7' }],
      other_push_devices: 1,
    });
    expect((await api.delete(`${theirs}/${THEIRS}`, at(PC))).statusCode).toBe(204);
    expect((await api.get('/v1/me', at(THEIRS, viewer))).statusCode).toBe(401);
    expect(idp.sessions.has(THEIRS)).toBe(false);
    expect(await pushes()).toEqual(['mine']);
    expect(kicked).toHaveLength(1);
    expect((await owner.query('SELECT 1 FROM user_devices')).rowCount).toBe(0);
    expect(await audit()).toEqual([{ actor_name: boss.displayName, object_name: viewer.displayName, names: ['Chrome (Windows)'] }]);
    expect((await api.delete(`${theirs}/${THEIRS}`, at(PC))).statusCode).toBe(404);
  });

  it('бүгдийг гаргах: хэд хэдэн төхөөрөмж нэг бичлэг; өөрөө гарсан нь бүртгэгдэхгүй', async () => {
    idp.sessions.set('their-phone', { id: 'their-phone', userId: viewer.idpSubject, ipAddress: '203.0.113.8', start: 1, lastAccess: 2 });
    await login(THEIRS, device('v'), viewer);
    await push(null, 'old', viewer.id);
    expect((await api.delete(theirs, at(PC))).statusCode).toBe(204);
    expect([...idp.sessions.keys()].sort()).toEqual([PC, PHONE, CAFE].sort());
    expect(await pushes()).toEqual([]);
    expect(await audit()).toEqual([
      { actor_name: boss.displayName, object_name: viewer.displayName, names: ['Chrome (Windows)', 'Танигдаагүй хөтөч'] },
    ]);
    // Давтан дарахад юу ч нэмэгдэхгүй; удирдагч өөрөөсөө гарсан нь байгууллагын бүртгэлд орохгүй.
    expect((await api.delete(theirs, at(PC))).statusCode).toBe(204);
    expect((await api.delete(URL, at(PC))).statusCode).toBe(204);
    expect(await audit()).toHaveLength(1);
  });

  it('утсаа гээсэн: баталгаажуулах аппыг салгахад токен ч шууд хүчингүй', async () => {
    await push(THEIRS, 'theirs', viewer.id);
    await api.post(`/v1/users/${viewer.id}/reset-mfa`, at(PC), {});
    expect((await api.get('/v1/me', at(THEIRS, viewer))).statusCode).toBe(401);
    expect(await pushes()).toEqual([]);
  });

  it('эрхгүй, өөрийнх 403; өөр хүний session 404; Keycloak унасан 503', async () => {
    const calls = (url: string, sid: string, who: ReturnType<typeof at>) => [api.get(url, who), api.delete(url, who), api.delete(`${url}/${sid}`, who)];
    const codes = async (xs: ReturnType<typeof calls>) => (await Promise.all(xs)).map((r) => r.statusCode);
    expect(await codes(calls(`/v1/users/${boss.id}/sessions`, PHONE, at(THEIRS, viewer)))).toEqual([403, 403, 403]);
    expect(await codes(calls(`/v1/users/${boss.id}/sessions`, PHONE, at(PC)))).toEqual([403, 403, 403]);
    expect((await api.delete(`${theirs}/${PHONE}`, at(PC))).statusCode).toBe(404);
    idp.down = true;
    expect(await codes(calls(theirs, THEIRS, at(PC)))).toEqual([503, 503, 503]);
    expect(idp.sessions.size).toBe(4);
    expect((await owner.query('SELECT 1 FROM user_sessions')).rowCount).toBe(0);
  });
});

describe('шинэ төхөөрөмжийн и-мэйл', () => {
  it('анхнаасаа унтраалттай; танил хөтчийг бүртгэсээр байх тул асаасны дараа зөвхөн танихгүйд', async () => {
    expect((await api.get(URL, at(PC))).json()).toMatchObject({ new_device_mail: false });
    await login(PC, device('a'));
    expect(await queued()).toEqual([]);
    await setMail(true);
    expect((await api.get(URL, at(PC))).json()).toMatchObject({ new_device_mail: true });
    await login(PC, device('a'));
    await login('session-computer-2', device('a'));
    expect(await queued()).toEqual([]);
    await login(CAFE, device('b'));
    await login(CAFE, device('b'));
    // Нэг хөтчийг хоёр хүн ашиглавал хүн бүрд тусдаа; асаагаагүй хүнд очихгүй.
    await login(THEIRS, device('a'), viewer);
    expect(await queued()).toEqual([CAFE]);
    const { rows } = await owner.query<{ h: string }>(`SELECT encode(device_hash, 'escape') AS h FROM user_devices`);
    expect(JSON.stringify(rows)).not.toContain('aaaa');
  });

  it('гаргасан төхөөрөмж дахин нэвтэрвэл дахин мэдэгдэнэ, одоогийн хөтөч танил хэвээр', async () => {
    await setMail(true);
    await login(PC, device('a'));
    await login(CAFE, device('b'));
    await login(PHONE, device('a'));
    await owner.query('DELETE FROM user_login_mails');
    expect((await api.delete(`${URL}/${CAFE}`, at(PC))).statusCode).toBe(204);
    // PHONE нь одоогийнхтой нэг хөтөч: гаргасан ч хөтөч нь танил.
    expect((await api.delete(`${URL}/${PHONE}`, at(PC))).statusCode).toBe(204);
    await login('session-again-pc', device('a'));
    await login('session-again-cafe', device('b'));
    expect(await queued()).toEqual(['session-again-cafe']);
    expect((await api.delete(URL, at(PC))).statusCode).toBe(204);
    await login('session-third-pc', device('a'));
    await login('session-third-cafe', device('b'));
    expect(await queued()).toEqual(['session-again-cafe', 'session-third-cafe']);
  });

  it('танигчгүй бүртгэл мэдэгдэл үүсгэхгүй, өмнөх танигчийг арилгахгүй; буруу бие 400', async () => {
    await setMail(true);
    await login(CAFE, device('b'));
    await owner.query('DELETE FROM user_login_mails');
    expect((await api.put(`${URL}/current`, at(CAFE), { user_agent: CHROME })).statusCode).toBe(204);
    expect(await queued()).toEqual([]);
    expect((await owner.query('SELECT 1 FROM user_sessions WHERE device_hash IS NOT NULL')).rowCount).toBe(1);
    expect((await api.put(`${URL}/current`, at(PC), { user_agent: CHROME, device_id: 'short' })).statusCode).toBe(400);
    expect((await api.put(`${URL}/mail`, at(PC), {})).statusCode).toBe(400);
  });

  it('танил хөтчийн жагсаалт 50-аас хэтрэхгүй, хамгийн хуучин нь хасагдана', async () => {
    await owner.query(
      `INSERT INTO user_devices (tenant_id, user_id, device_hash, last_seen_at)
       SELECT $1, $2, sha256(n::text::bytea), now() - n * interval '1 day' FROM generate_series(1, 50) n`,
      [t.tenant.id, boss.id],
    );
    await login(PC, device('a'));
    const { rows } = await owner.query(`SELECT count(*)::int AS n, bool_or(device_hash = sha256('50'::bytea)) AS oldest FROM user_devices`);
    expect(rows).toEqual([{ n: 50, oldest: false }]);
  });

  it('notify процесс илгээнэ: дараалалд орсны дараа унтраасан ч', async () => {
    const mails: string[] = [];
    const smtp = fakeSmtp(mails);
    await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));
    await setMail(true);
    await login(CAFE, device('b'));
    await setMail(false);
    const notifier = await startNotifier(
      loadNotifyEnv({
        NOTIFY_DATABASE_URL: inject('notifyUrl'), NOTIFY_PORT: '0', NOTIFY_POLL_MS: '50', NOTIFY_SEND_TIMEOUT_MS: '2000',
        WEB_URL: 'http://localhost:3000', SMTP_HOST: '127.0.0.1', SMTP_PORT: String((smtp.address() as AddressInfo).port),
      }),
      () => undefined,
    );
    try {
      const state = async () => (await owner.query<{ s: string }>('SELECT state AS s FROM user_login_mails')).rows[0]?.s;
      await expect.poll(state, { timeout: 15_000 }).toBe('sent');
      expect(mails.filter((m) => m.includes(boss.email))).toHaveLength(1);
      const metrics = await (await fetch(`http://127.0.0.1:${String(notifier.port)}/metrics`)).text();
      expect(metrics).toContain('notify_pending{channel="login_email"} 0');
    } finally {
      await notifier.close();
      await new Promise((r) => smtp.close(r));
    }
  });
});
