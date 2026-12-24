// Дэмжлэг харилцагчийн өмнөөс суурилуулалтын ажил үүсгэх (ADR-0023, ADR-0016): эрх, байгууллагын зааг, холбоос
// бодитоор ажиллах, харилцагчид харагдах, аудит.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { AdminAppModule } from '../../src/admin/admin-app.module';
import { ADMIN_ENV, loadAdminEnv } from '../../src/admin/admin-env';
import type { AdminUnit } from '../../src/admin/installations.controller';
import { createPool } from '../../src/db/pool';
import type { JobInvite, JobView } from '../../src/install/job-view';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';
import { type FakeIdp, startFakeIdp } from './helpers/fake-idp';

const ISS = 'http://localhost:8180/realms/nomada-staff';
const ADMIN_PW = 'int_test_admin_pw';
const STAFF = {
  support: { id: 'db000000-0000-7000-8000-000000000001', sub: 'int-ij-support', role: 'support' },
  finance: { id: 'db000000-0000-7000-8000-000000000002', sub: 'int-ij-finance', role: 'finance' },
  installer: { id: 'db000000-0000-7000-8000-000000000003', sub: 'int-ij-installer', role: 'installer' },
} as const;
const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const seeds = buildSeed();
const t = seeds.find((s) => s.groups.length > 2) as TenantSeed;
const other = seeds.find((s) => s.tenant.id !== t.tenant.id) as TenantSeed;
const boss = t.users.find((u) => u.email.startsWith('owner@'));
if (!boss) throw new Error('owner');
const unitOf = (s: TenantSeed) => {
  const u = s.units.find((x) => x.status === 'active');
  if (!u) throw new Error('unit');
  return u;
};
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const jobsOf = (s: TenantSeed) => `/admin/v1/tenants/${s.tenant.id}/installation-jobs`;
const body = (over: object = {}) => ({
  installer_name: 'Бат',
  installer_phone: '+976 8811-2233',
  unit_ids: [unitOf(t).id],
  expires_on: day(5),
  reason: 'утсаар хүссэн #12',
  ...over,
});

let pair: Awaited<ReturnType<typeof generateKeyPair>>;
let jwks: Server;
let app: NestFastifyApplication;
let api: TestApp;
let idp: FakeIdp;
let owner: Pool;

async function call(method: 'GET' | 'POST' | 'PATCH', url: string, sub: string, payload?: Record<string, unknown>) {
  const token = await new SignJWT({ typ: 'Bearer' })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject(sub)
    .setIssuer(ISS)
    .setAudience('gps-admin-api')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(pair.privateKey);
  const headers = { authorization: `Bearer ${token}` };
  return app.getHttpAdapter().getInstance().inject({ method, url, headers, ...(payload ? { payload } : {}) });
}

const create = async (over: object = {}): Promise<{ job: JobView; invite: JobInvite }> => {
  const r = await call('POST', jobsOf(t), STAFF.support.sub, body(over));
  expect(r.statusCode, r.body).toBe(201);
  return r.json<{ job: JobView; invite: JobInvite }>();
};
const audit = async (): Promise<string[]> =>
  (
    await owner.query<{ a: string }>(
      `SELECT action || '|' || coalesce(reason, '-') AS a FROM platform.audit_log WHERE staff_id = $1 AND tenant_id = $2 ORDER BY id`,
      [STAFF.support.id, t.tenant.id],
    )
  ).rows.map((r) => r.a);

const clean = async () => {
  await owner.query('DELETE FROM installation_jobs');
  await owner.query('DELETE FROM app.installers');
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  idp = await startFakeIdp('installer');
  api = await startApp(idp.env);
  pair = await generateKeyPair('RS256');
  const keys = JSON.stringify({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
  jwks = createServer((_, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(keys);
  });
  await new Promise<void>((resolve) => jwks.listen(0, '127.0.0.1', resolve));
  await owner.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_admin_api') THEN
        CREATE ROLE gps_admin_api LOGIN PASSWORD '${ADMIN_PW}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
      END IF; END $$`);
  await owner.query('GRANT gps_platform TO gps_admin_api WITH INHERIT TRUE, SET FALSE');
  for (const s of Object.values(STAFF)) {
    await owner.query(`INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES ($1, $2, $3, 'x', $4)`, [
      s.id,
      s.sub,
      `${s.role}@ij.test`,
      s.role,
    ]);
  }
  const u = new URL(inject('ownerUrl'));
  u.username = 'gps_admin_api';
  u.password = ADMIN_PW;
  const moduleRef = await Test.createTestingModule({ imports: [AdminAppModule] })
    .overrideProvider(ADMIN_ENV)
    .useValue(
      loadAdminEnv({
        ADMIN_DATABASE_URL: u.toString(),
        ADMIN_OIDC_ISSUER: ISS,
        ADMIN_OIDC_JWKS_URL: `http://127.0.0.1:${String((jwks.address() as AddressInfo).port)}/certs`,
      }),
    )
    .compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
}, 300_000);
beforeEach(async () => {
  await clean();
});
afterAll(async () => {
  await clean();
  await app.close();
  await api.close();
  await idp.close();
  await owner.end();
  jwks.closeAllConnections();
  await new Promise((resolve) => jwks.close(resolve));
});

describe('/admin/v1/tenants/{id}/installation-jobs', () => {
  it('эрх: finance, installer үүрэг аль ч замд хүрэхгүй', async () => {
    const id = '00000000-0000-4000-8000-000000000000';
    const calls: [('GET' | 'POST' | 'PATCH'), string, Record<string, unknown>?][] = [
      ['GET', `/admin/v1/tenants/${t.tenant.id}/units?q=69`],
      ['GET', jobsOf(t)],
      ['POST', jobsOf(t), body()],
      ['PATCH', `${jobsOf(t)}/${id}`, { expires_on: day(3), reason: 'сунгах' }],
      ['POST', `${jobsOf(t)}/${id}/invite`, { reason: 'холбоос' }],
      ['POST', `${jobsOf(t)}/${id}/cancel`, { reason: 'цуцлах' }],
    ];
    for (const s of [STAFF.finance, STAFF.installer]) {
      for (const [m, url, b] of calls) expect((await call(m, url, s.sub, b)).statusCode, `${s.role} ${m} ${url}`).toBe(403);
    }
  });

  it('буруу оролт: шалтгаангүй, хоосон ажил, хол өдөр, утас, өөр байгууллагын машин → 400; байхгүй байгууллага → 404', async () => {
    const post = (b: Record<string, unknown>, s = t) => call('POST', jobsOf(s), STAFF.support.sub, b);
    for (const over of [
      { reason: undefined },
      { reason: ' a ' },
      { unit_ids: [] },
      { expires_on: day(40) },
      { installer_phone: '12' },
      { unit_ids: [unitOf(other).id] },
    ]) {
      expect((await post(body(over))).statusCode, JSON.stringify(over)).toBe(400);
    }
    const nobody = { tenant: { id: 'db000000-0000-7000-8000-0000000000ff' } } as TenantSeed;
    expect((await post(body(), nobody)).statusCode).toBe(404);
    expect((await call('POST', '/admin/v1/tenants/x/installation-jobs', STAFF.support.sub, body())).statusCode).toBe(404);
    expect((await owner.query('SELECT 1 FROM installation_jobs WHERE tenant_id = $1', [t.tenant.id])).rowCount).toBe(0);
  });

  it('үүсгэсэн холбоосоор суурилуулагч нэвтэрнэ; харилцагч хэн үүсгэснийг хараад өөрөө цуцална', async () => {
    const { job, invite } = await create({ note: ' Баруун хаалга ' });
    expect(job).toMatchObject({ status: 'invited', by_support: true, created_by: null, installer_phone: '88112233', note: 'Баруун хаалга' });
    expect(job.units.map((u) => u.id)).toEqual([unitOf(t).id]);

    const seen = (await api.get(`/v1/installation-jobs/${job.id}`, boss)).json() as JobView;
    expect(seen).toEqual(job);

    const set = await api.post('/v1/installer-activation', undefined, { token: invite.token, pin: '482917' });
    expect(set.statusCode, set.rawPayload.toString()).toBeLessThan(300);
    const list = await call('GET', jobsOf(t), STAFF.support.sub);
    expect(list.json<{ data: JobView[] }>().data).toMatchObject([{ id: job.id, status: 'accepted' }]);

    expect((await api.post(`/v1/installation-jobs/${job.id}/cancel`, boss, {})).statusCode).toBe(204);
    const late = await call('POST', `${jobsOf(t)}/${job.id}/cancel`, STAFF.support.sub, { reason: 'хойшилсон' });
    expect(late.statusCode).toBe(409);
    const closed = await call('GET', `${jobsOf(t)}?status=closed`, STAFF.support.sub);
    expect(closed.json<{ data: JobView[] }>().data.map((j) => j.status)).toEqual(['cancelled']);
  });

  it('шинэ холбоос хуучныг хүчингүй болгоно; өөр байгууллагын замаар хүрэхгүй; сунгах', async () => {
    const { job, invite } = await create();
    const check = async (token: string) => (await api.post('/v1/installer-activation/check', undefined, { token })).statusCode;
    expect(await check(invite.token)).toBeLessThan(300);
    const re = await call('POST', `${jobsOf(t)}/${job.id}/invite`, STAFF.support.sub, { reason: 'холбоос алдсан' });
    expect(re.statusCode, re.body).toBe(201);
    expect(await check(invite.token)).toBe(410);
    expect(await check(re.json<JobInvite>().token)).toBeLessThan(300);

    for (const [m, rest, b] of [
      ['PATCH', '', { expires_on: day(9), reason: 'сунгах' }],
      ['POST', '/invite', { reason: 'холбоос' }],
      ['POST', '/cancel', { reason: 'цуцлах' }],
    ] as const) {
      expect((await call(m, `${jobsOf(other)}/${job.id}${rest}`, STAFF.support.sub, b)).statusCode, rest).toBe(404);
    }
    const longer = await call('PATCH', `${jobsOf(t)}/${job.id}`, STAFF.support.sub, { expires_on: day(9), reason: 'сунгах' });
    expect(longer.json<JobView>().expires_on).toBe(day(9));
  });

  it('PIN шинэчлэх хязгаарыг харилцагчтай хамт тоолно', async () => {
    const { job } = await create();
    for (let i = 0; i < 2; i++) {
      expect((await api.post(`/v1/installation-jobs/${job.id}/invite`, boss, { reset_pin: true })).statusCode).toBe(201);
    }
    const reset = () => call('POST', `${jobsOf(t)}/${job.id}/invite`, STAFF.support.sub, { reset_pin: true, reason: 'PIN мартсан' });
    expect((await reset()).statusCode).toBe(201);
    expect((await reset()).statusCode).toBe(429);
    expect((await api.post(`/v1/installation-jobs/${job.id}/invite`, boss, { reset_pin: true })).statusCode).toBe(429);
  });

  it('суурилуулагчийн нэвтрэлт: зөвхөн дэмжлэг, ажлынх нь мөрөөс', async () => {
    const { job } = await create({ installer_phone: '88112299' });
    const url = `${jobsOf(t)}/${job.id}/logins`;
    expect((await call('GET', url, STAFF.support.sub)).json()).toEqual({ data: [] });
    const login = '1e000000-0000-4000-8000-0000000000a9';
    await owner.query(`INSERT INTO app.installers (login) VALUES ('88112299') ON CONFLICT DO NOTHING`);
    await owner.query(
      `INSERT INTO app.installer_login_events (id, installer_id, at, failure, ip)
       SELECT $1, id, '2026-12-24T01:02:03Z', 'credentials', '203.0.113.5' FROM app.installers WHERE login = '88112299'`,
      [login],
    );
    try {
      expect((await call('GET', url, STAFF.support.sub)).json()).toEqual({
        data: [{ id: login, at: '2026-12-24T01:02:03.000Z', failure: 'credentials', ip: '203.0.113.5' }],
      });
      expect((await call('GET', url, STAFF.finance.sub)).statusCode).toBe(403);
      expect((await call('GET', `${jobsOf(other)}/${job.id}/logins`, STAFF.support.sub)).statusCode).toBe(404);
      expect((await audit()).at(-1)).toBe('installer.logins|-');
      expect((await api.get(`/v1/installation-jobs/${job.id}/logins`, boss)).statusCode).toBe(404);
    } finally {
      await owner.query(`DELETE FROM app.installers WHERE login = '88112299'`);
    }
  });

  it('машин хайх: зөвхөн тухайн байгууллагынх, аудиттай; token аудитад байхгүй', async () => {
    const before = (await audit()).length;
    const u = unitOf(t);
    const search = (q: string, s = t) =>
      call('GET', `/admin/v1/tenants/${s.tenant.id}/units?q=${encodeURIComponent(q)}`, STAFF.support.sub);
    const hit = await search(u.name);
    expect(hit.json<{ items: AdminUnit[] }>().items.map((x) => x.id)).toContain(u.id);
    const away = await search(u.name, other);
    expect(away.json<{ items: AdminUnit[] }>().items.map((x) => x.id)).not.toContain(u.id);
    expect((await search('6')).statusCode).toBe(400);
    expect((await search('69\u000029')).statusCode).toBe(400);

    const { job, invite } = await create();
    expect((await call('POST', `${jobsOf(t)}/${job.id}/cancel`, STAFF.support.sub, { reason: 'хойшилсон' })).statusCode).toBe(204);
    expect((await audit()).slice(before)).toEqual([
      'units.search|-',
      'installation_job.create|утсаар хүссэн #12',
      'installation_job.cancel|хойшилсон',
    ]);
    const leak = await owner.query('SELECT 1 FROM platform.audit_log a WHERE strpos(a::text, $1) > 0', [invite.token]);
    expect(leak.rowCount).toBe(0);
  });
});
