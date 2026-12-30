// Туршилтын функц (ADR-0029): админ API асаана → харилцагчийн `/v1/me` шууд харна, өөр байгууллагад нэвтрэхгүй.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AdminAppModule } from '../../src/admin/admin-app.module';
import { ADMIN_ENV, loadAdminEnv } from '../../src/admin/admin-env';
import type { AdminFlag } from '../../src/admin/flags.controller';
import { createPool } from '../../src/db/pool';
import { buildSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp, type TestUser } from './helpers/app';

const ISS = 'http://localhost:8180/realms/nomada-staff';
interface Org { id: string; name: string; sub: string }
const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [a, b] = buildSeed().map((s) => ({ ...s.tenant, sub: s.users[0]?.idpSubject ?? '' })) as unknown as [Org, Org, ...Org[]];
const user = (t: Org): TestUser => ({ tenantId: t.id, idpSubject: t.sub });
const KEY = 'languages';

let owner: Pool;
let app: TestApp;
let admin: NestFastifyApplication;
let jwks: Server;
let pair: Awaited<ReturnType<typeof generateKeyPair>>;

async function call(method: 'GET' | 'PUT', url: string, body?: object, sub = 'int-fl-support'): Promise<{ status: number; body: string }> {
  const token = await new SignJWT({ typ: 'Bearer' })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject(sub)
    .setIssuer(ISS)
    .setAudience('gps-admin-api')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(pair.privateKey);
  const r = await admin.getHttpAdapter().getInstance().inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(body ? { payload: body } : {}) });
  return { status: r.statusCode, body: r.body };
}
const set = async (tenant_id: string | null, enabled: boolean) =>
  (await call('PUT', `/admin/v1/flags/${KEY}`, { tenant_id, enabled, reason: 'туршилт' })).status;
const flagsOf = async (t: Org): Promise<unknown> => ((await app.get('/v1/me', user(t))).json() as { flags: unknown }).flags;
const listed = async () => (JSON.parse((await call('GET', '/admin/v1/flags')).body) as { items: AdminFlag[] }).items.find((f) => f.key === KEY);
const clear = async () => {
  await owner.query('DELETE FROM tenant_flags');
  await owner.query('DELETE FROM app.feature_flags');
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await clear();
  await owner.query(`DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_admin_api') THEN
      CREATE ROLE gps_admin_api LOGIN PASSWORD 'int_test_admin_pw' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; END IF; END $$`);
  await owner.query('GRANT gps_platform TO gps_admin_api WITH INHERIT TRUE, SET FALSE');
  await owner.query(
    `INSERT INTO platform.staff (id, idp_subject, email, display_name, role)
     VALUES (gen_random_uuid(), 'int-fl-support', 'support@fl.test', 'Дэмжлэг', 'support'), (gen_random_uuid(), 'int-fl-installer', 'installer@fl.test', 'Суурилуулагч', 'installer')`,
  );
  pair = await generateKeyPair('RS256');
  const body = JSON.stringify({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
  jwks = createServer((_, res) => res.setHeader('content-type', 'application/json').end(body));
  await new Promise<void>((r) => jwks.listen(0, '127.0.0.1', r));
  const u = new URL(inject('ownerUrl'));
  u.username = 'gps_admin_api';
  u.password = 'int_test_admin_pw';
  const ref = await Test.createTestingModule({ imports: [AdminAppModule] })
    .overrideProvider(ADMIN_ENV)
    .useValue(
      loadAdminEnv({
        ADMIN_DATABASE_URL: u.toString(), ADMIN_OIDC_ISSUER: ISS,
        ADMIN_OIDC_JWKS_URL: `http://127.0.0.1:${String((jwks.address() as AddressInfo).port)}/certs`,
      }),
    )
    .compile();
  admin = ref.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  await admin.init();
  await admin.getHttpAdapter().getInstance().ready();
  app = await startApp();
}, 300_000);

afterAll(async () => {
  await app.close();
  await admin.close();
  await clear();
  await owner.end();
  jwks.closeAllConnections();
  await new Promise((r) => jwks.close(r));
});

describe('туршилтын функц', () => {
  it('анхдагч нь унтраалттай; нэг байгууллагад асаахад зөвхөн түүнд, дараагийн хүсэлтээс', async () => {
    expect(await flagsOf(a)).toEqual([]);
    expect(await set(a.id, true)).toBe(204);
    expect(await flagsOf(a)).toEqual([KEY]);
    expect(await flagsOf(b)).toEqual([]);
    expect(await listed()).toMatchObject({ everyone: false, overdue: false, tenants: [{ id: a.id, name: a.name }] });
  });

  it('хэл: функцгүй бол 403, асаасны дараа хадгалагдана, унтарвал монгол; цагийн бүс хөндөгдөхгүй', async () => {
    const lang = async () => ((await app.get('/v1/me', user(a))).json() as { preferences: { language: string } }).preferences.language;
    const put = async (body: object) => (await app.put('/v1/me/preferences', user(a), body)).statusCode;
    await set(a.id, false);
    expect(await put({ language: 'en' })).toBe(403);
    expect(await put({ language: 'mn' })).toBe(200);
    expect(await set(a.id, true)).toBe(204);
    try {
      expect(await put({ timezone: 'Asia/Tokyo' })).toBe(200);
      const saved = await app.put('/v1/me/preferences', user(a), { language: 'en' });
      expect(saved.json()).toMatchObject({ language: 'en', own_timezone: 'Asia/Tokyo' });
      expect(await put({ timezone: null })).toBe(200);
      expect(await lang()).toBe('en');
      await set(a.id, false);
      expect(await lang()).toBe('mn');
      const log = await owner.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND changes ? 'language'", [a.id]);
      expect(log.rows[0]?.n, 'хувийн тохиргоо бүртгэлд орохгүй').toBe(0);
    } finally {
      await owner.query('UPDATE users SET language = NULL, timezone = NULL WHERE tenant_id = $1', [a.id]);
      await set(a.id, true);
    }
  });

  it('бүгдэд нээж буцаахад тусад нь асаасан нь үлдэнэ', async () => {
    expect(await set(null, true)).toBe(204);
    expect(await flagsOf(a)).toEqual([KEY]);
    expect(await flagsOf(b)).toEqual([KEY]);
    expect(await set(null, false)).toBe(204);
    expect(await flagsOf(a)).toEqual([KEY]);
    expect(await flagsOf(b)).toEqual([]);
    expect(await set(a.id, false)).toBe(204);
    expect(await flagsOf(a)).toEqual([]);
  });

  it('кодод байхгүй түлхүүрийн мөр хаана ч гарахгүй', async () => {
    await owner.query(`INSERT INTO app.feature_flags (key, everyone, updated_by) SELECT 'removed_one', true, id FROM platform.staff WHERE idp_subject = 'int-fl-support'`);
    expect(await flagsOf(a)).toEqual([]);
    expect((await call('GET', '/admin/v1/flags')).body).not.toContain('removed_one');
  });

  it('эрх, буруу хүсэлт', async () => {
    const ok = { tenant_id: a.id, enabled: true, reason: 'туршилт' };
    expect((await call('GET', '/admin/v1/flags', undefined, 'int-fl-installer')).status).toBe(403);
    expect((await call('PUT', `/admin/v1/flags/${KEY}`, ok, 'int-fl-installer')).status).toBe(403);
    expect((await call('PUT', '/admin/v1/flags/removed_one', ok)).status).toBe(404);
    expect((await call('PUT', `/admin/v1/flags/${KEY}`, { ...ok, tenant_id: '5e000000-0000-7000-8000-00000000ffff' })).status).toBe(404);
    expect((await call('PUT', `/admin/v1/flags/${KEY}`, { ...ok, reason: ' ' })).status).toBe(400);
    // Байгууллагаа мартсан хүсэлт бүгдэд нээж болохгүй.
    expect((await call('PUT', `/admin/v1/flags/${KEY}`, { enabled: true, reason: 'туршилт' })).status).toBe(400);
    expect(await flagsOf(a)).toEqual([]);
  });
});
