// Дэмжлэгийн ажилтан хэрэглэгчээр нэвтэрч харах (ADR-0030): админ API → холбоос → зөвхөн унших session → дуусгах.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AdminAppModule } from '../../src/admin/admin-app.module';
import { ADMIN_ENV, loadAdminEnv } from '../../src/admin/admin-env';
import type { SupportViewUser } from '../../src/admin/support-view.controller';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp, type TestUser } from './helpers/app';
import { declaredRoutes } from './helpers/routes';

const ISS = 'http://localhost:8180/realms/nomada-staff';
const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [a, b] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const at = (t: TenantSeed, i: number) => {
  const u = t.users[i];
  if (!u) throw new Error('seed: хэрэглэгч алга');
  return u;
};
const boss: TestUser = { tenantId: a.tenant.id, idpSubject: at(a, 0).idpSubject };
const NIL = '00000000-0000-4000-8000-000000000000';

let owner: Pool;
let app: TestApp;
let admin: NestFastifyApplication;
let jwks: Server;
let pair: Awaited<ReturnType<typeof generateKeyPair>>;

async function call(method: 'GET' | 'POST', url: string, body?: object, sub = 'int-sv-support'): Promise<{ status: number; body: string }> {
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
const base = `/admin/v1/tenants/${a.tenant.id}/support-view`;
/** Холбоосын token. */
async function link(user = at(a, 0).id): Promise<string> {
  const r = await call('POST', base, { user_id: user, reason: 'Хүсэлт 12' });
  expect(r.status, r.body).toBe(201);
  return (JSON.parse(r.body) as { url: string }).url.split('/support-view#')[1] ?? '';
}
const open = (token: string) => app.post('/v1/support-view/open', undefined, { token });
async function session(user?: string): Promise<Record<string, string>> {
  const r = await open(await link(user));
  expect(r.statusCode).toBe(200);
  return { authorization: `Bearer ${(r.json() as { token: string }).token}` };
}
const get = (url: string, h: Record<string, string>) => app.get(url, undefined, h);
const code = (r: { json(): unknown }) => (r.json() as { code?: string }).code;

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await owner.query(`DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_admin_api') THEN
      CREATE ROLE gps_admin_api LOGIN PASSWORD 'int_test_admin_pw' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; END IF; END $$`);
  await owner.query('GRANT gps_platform TO gps_admin_api WITH INHERIT TRUE, SET FALSE');
  await owner.query(
    `INSERT INTO platform.staff (id, idp_subject, email, display_name, role)
     VALUES (gen_random_uuid(), 'int-sv-support', 'support@sv.test', 'Дэмжлэг', 'support'), (gen_random_uuid(), 'int-sv-installer', 'installer@sv.test', 'Суурилуулагч', 'installer')`,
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
  await owner.end();
  jwks.closeAllConnections();
  await new Promise((r) => jwks.close(r));
});

describe('хэрэглэгчээр нэвтэрч харах', () => {
  it('холбоос нэг удаа; хэрэглэгчийн эрхээр харна; «сүүлд орсон» хөндөгдөхгүй', async () => {
    const users = JSON.parse((await call('GET', `${base}/users`)).body) as { items: SupportViewUser[] };
    expect(users.items.map((u) => u.id)).toContain(at(a, 0).id);
    await owner.query('UPDATE users SET last_seen_at = NULL WHERE id = $1', [at(a, 0).id]);
    const token = await link();
    const first = await open(token);
    expect(first.statusCode).toBe(200);
    const s = first.json() as { token: string; expires_at: string; user_id: string };
    expect(s.user_id).toBe(at(a, 0).id);
    const left = Date.parse(s.expires_at) - Date.now();
    expect(left).toBeGreaterThan(59 * 60_000);
    expect(left).toBeLessThanOrEqual(60 * 60_000 + 5_000);
    expect((await open(token)).statusCode).toBe(410);

    const h = { authorization: `Bearer ${s.token}` };
    const me = (await get('/v1/me', h)).json() as Record<string, unknown>;
    expect(me).toMatchObject({ tenant_id: a.tenant.id, user_id: at(a, 0).id, session_id: null, support_view: { staff_name: 'Дэмжлэг' } });
    expect((await app.get('/v1/me', boss)).json()).toMatchObject({ support_view: null });
    await owner.query('UPDATE users SET last_seen_at = NULL WHERE id = $1', [at(a, 0).id]);
    expect((await get('/v1/units?limit=5', h)).statusCode).toBe(200);
    const [row] = (await owner.query<{ last_seen_at: Date | null }>('SELECT last_seen_at FROM users WHERE id = $1', [at(a, 0).id])).rows;
    expect(row?.last_seen_at).toBeNull();
  });

  it('бүлгээр хязгаарлагдсан хэрэглэгчээр ороход тэр хүний харах машин л гарна', async () => {
    const limited = a.users.find((u) => u.unitAccess === 'groups');
    if (!limited) throw new Error('seed: groups хэрэглэгч алга');
    const ids = (r: { json(): unknown }) => (r.json() as { data: { id: string }[] }).data.map((u) => u.id).sort();
    const own = await app.get('/v1/units?limit=1000', { tenantId: a.tenant.id, idpSubject: limited.idpSubject });
    const seen = ids(await get('/v1/units?limit=1000', await session(limited.id)));
    expect(seen).toEqual(ids(own));
    expect(seen.length).toBeLessThan(a.units.length);
  });

  it('тэмдэглээгүй endpoint бүр хаалттай; тэмдэглэсэн нь зөвхөн уншилт', async () => {
    const h = await session();
    const routes = declaredRoutes().filter((r) => !r.open);
    const marked = routes.filter((r) => r.supportView);
    expect(marked.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`).sort()).toEqual([
      'POST /v1/realtime/token', 'POST /v1/support-view/end',
    ]);
    // Файл, зураг, чат, түлхүүр, IP хаяг, командын бичвэр хэзээ ч нээгдэхгүй.
    expect(marked.map((r) => r.path).filter((p) => /file|photo|export|chat|api-keys|webhook|invoice|login|session|command|support\/|install/.test(p))).toEqual([]);
    const leaks: string[] = [];
    for (const r of routes.filter((x) => !x.supportView)) {
      const url = r.path.replace(/:[a-z_]+/g, NIL);
      const res =
        r.method === 'GET' ? await get(url, h)
        : r.method === 'POST' ? await app.post(url, undefined, {}, h)
        : r.method === 'PATCH' ? await app.patch(url, undefined, {}, h)
        : null;
      if (res && (res.statusCode !== 403 || code(res) !== 'support_view_readonly')) leaks.push(`${r.method} ${r.path} → ${String(res.statusCode)}`);
    }
    expect(leaks).toEqual([]);
    expect((await get('/v1/states?limit=1', h)).statusCode).toBe(200);
    const rt = async (purpose: string) => (await app.post('/v1/realtime/token', undefined, { purpose }, h)).statusCode;
    expect([await rt('positions'), await rt('chat')]).toEqual([200, 403]);
  }, 60_000);

  it('эзэн бүртгэлээсээ хэн, хэнээр, ямар шалтгаанаар орсныг харна; өөр байгууллагад гарахгүй', async () => {
    const list = async (u: TestUser) => ((await app.get('/v1/audit-log?object_type=support_view&limit=1', u)).json() as { data: Record<string, unknown>[] }).data;
    expect((await list(boss))[0]).toMatchObject({
      actor: { kind: 'support', name: 'Дэмжлэг' },
      object: { type: 'support_view', name: expect.any(String) as unknown },
      changes: expect.arrayContaining([{ field: 'reason', new: 'Хүсэлт 12' }]) as unknown,
    });
    expect(await list({ tenantId: b.tenant.id, idpSubject: at(b, 0).idpSubject })).toEqual([]);
  });

  it('дуусгах, хугацаа дуусах, ажилтны эрх хасагдах: шууд 401', async () => {
    const h = await session();
    expect((await app.post('/v1/support-view/end', undefined, undefined, h)).statusCode).toBe(204);
    expect((await get('/v1/me', h)).statusCode).toBe(401);
    const late = await session();
    await owner.query(`UPDATE support_views SET started_at = now() - interval '61 minutes', expires_at = now() - interval '1 minute' WHERE ended_at IS NULL AND started_at IS NOT NULL`);
    expect((await get('/v1/me', late)).statusCode).toBe(401);
    const off = at(a, 1).id;
    const closed = await session(off);
    await owner.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [off]);
    expect((await get('/v1/me', closed)).statusCode).toBe(401);
    await owner.query(`UPDATE users SET status = 'active' WHERE id = $1`, [off]);
    const fired = await session();
    await owner.query(`UPDATE platform.staff SET status = 'disabled' WHERE idp_subject = 'int-sv-support'`);
    expect((await get('/v1/me', fired)).statusCode).toBe(401);
    await owner.query(`UPDATE platform.staff SET status = 'active' WHERE idp_subject = 'int-sv-support'`);
  });

  it('эрх, буруу хүсэлт; холбоосын token session болж чадахгүй, энгийн хэрэглэгч дуусгах endpoint ашиглахгүй', async () => {
    const ok = { user_id: at(a, 0).id, reason: 'туршилт' };
    expect((await call('POST', base, ok, 'int-sv-installer')).status).toBe(403);
    expect((await call('GET', `${base}/users`, undefined, 'int-sv-installer')).status).toBe(403);
    expect((await call('POST', base, { ...ok, reason: ' ' })).status).toBe(400);
    expect((await call('POST', base, { ...ok, user_id: at(b, 0).id })).status).toBe(404);
    const token = await link();
    expect((await get('/v1/me', { authorization: `Bearer ${token}` })).statusCode).toBe(401);
    expect((await get('/v1/me', { authorization: `Bearer sup_${token.slice(4)}` })).statusCode).toBe(401);
    expect((await open('spl_x')).statusCode).toBe(410);
    expect((await app.post('/v1/support-view/end', boss)).statusCode).toBe(403);
  });
});
