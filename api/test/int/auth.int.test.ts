// JWT guard бүтэн апп-аар (Nest + Fastify + PgBouncer/RLS): token → tenant + хэрэглэгч санаас, өөр tenant-ийн
// хэрэглэгч рүү хэзээ ч хүрэхгүй. JWKS-ийг тестийн HTTP сервер өгнө (Keycloak-ийн оронд).
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppModule } from '../../src/app.module';
import { createHttpAdapter } from '../../src/common/http-adapter';
import { ENV } from '../../src/config/config.module';
import { loadEnv } from '../../src/config/env';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';

const ISS = 'http://localhost:8180/realms/gps';
const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const seed = buildSeed();
const [small, medium] = seed as [TenantSeed, TenantSeed, ...TenantSeed[]];

let app: NestFastifyApplication;
let owner: Pool;
let jwks: Server;
let key: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};

const token = (sub: string, tenantId: string, claims: Record<string, unknown> = {}) =>
  new SignJWT({ typ: 'Bearer', tenant_id: tenantId, ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject(sub)
    .setIssuer(ISS)
    .setAudience(['account', 'gps-api'])
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(key);

const get = (url: string, auth?: string) =>
  app.getHttpAdapter().getInstance().inject({ method: 'GET', url, headers: auth ? { authorization: auth } : {} });

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  key = pair.privateKey;
  const body = JSON.stringify({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
  jwks = createServer((_, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(body);
  });
  await new Promise<void>((resolve) => jwks.listen(0, '127.0.0.1', resolve));

  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);

  const env = loadEnv({
    DATABASE_URL: inject('appUrl'),
    VALKEY_URL: inject('valkeyUrl'),
    OIDC_ISSUER: ISS,
    CENTRIFUGO_TOKEN_HMAC_SECRET: 'int_test_centrifugo_secret',
    OIDC_JWKS_URL: `http://127.0.0.1:${String((jwks.address() as AddressInfo).port)}/certs`,
  });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ENV)
    .useValue(env)
    .compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(createHttpAdapter());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});

afterAll(async () => {
  await app.close();
  await owner.end();
  jwks.closeAllConnections();
  await new Promise((resolve) => jwks.close(resolve));
});

describe('JWT guard', () => {
  it('healthz нээлттэй, бусад нь token-гүй бол 401', async () => {
    expect((await get('/healthz')).statusCode).toBe(200);
    const none = await get('/v1/me');
    expect(none.statusCode).toBe(401);
    expect(none.headers['www-authenticate']).toBe('Bearer realm="gps"');
    const lower = await get('/v1/me', `bearer ${await token(user(small, 'owner').idpSubject, small.tenant.id)}`);
    expect(lower.statusCode).toBe(200);
    expect((await get('/v1/me', 'Bearer abc')).statusCode).toBe(401);
    const expired = await new SignJWT({ typ: 'Bearer', tenant_id: small.tenant.id })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setSubject(user(small, 'owner').idpSubject)
      .setIssuer(ISS)
      .setAudience('gps-api')
      .setIssuedAt(Math.floor(Date.now() / 1000) - 600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 300)
      .sign(key);
    const res = await get('/v1/me', `Bearer ${expired}`);
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer realm="gps", error="invalid_token"');
    const t = await token(user(small, 'owner').idpSubject, small.tenant.id);
    expect((await get('/v1/me', `Basic ${t}`)).statusCode).toBe(401);
    expect((await get('/v1/me', `Bearer ${t}x`)).statusCode).toBe(401);
  });

  it('эзэн: tenant, үүрэг, бүх эрх санаас', async () => {
    const o = user(small, 'owner');
    const res = await get('/v1/me', `Bearer ${await token(o.idpSubject, small.tenant.id)}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json<Record<string, unknown>>();
    expect(body).toMatchObject({ tenant_id: small.tenant.id, user_id: o.id, email: o.email, unit_access: 'all' });
    expect(body['permissions']).toContain('users.manage');
    expect(body).not.toHaveProperty('sub');
  });

  it('tenant блоклогдвол: /v1/me төлөвтэй 200, бусад нь 402 (soft_blocked) / 403 (suspended)', async () => {
    const o = user(small, 'owner');
    const auth = `Bearer ${await token(o.idpSubject, small.tenant.id)}`;
    const setStatus = (s: string) => owner.query('UPDATE tenants SET status = $1 WHERE id = $2', [s, small.tenant.id]);
    try {
      expect((await get('/v1/me', auth)).json<{ tenant_status: string }>().tenant_status).toBe('active');
      await setStatus('soft_blocked');
      const me = await get('/v1/me', auth);
      expect(me.statusCode).toBe(200);
      expect(me.json<{ tenant_status: string }>().tenant_status).toBe('soft_blocked');
      const states = await get('/v1/states', auth);
      expect(states.statusCode).toBe(402);
      expect(states.json<{ code: string }>().code).toBe('tenant_soft_blocked');
      await setStatus('suspended');
      const blocked = await get('/v1/states', auth);
      expect(blocked.statusCode).toBe(403);
      expect(blocked.json<{ code: string }>().code).toBe('tenant_suspended');
      expect((await get('/v1/me', auth)).statusCode).toBe(200);
      // Бусад tenant хөндөгдөхгүй.
      const m = user(medium, 'owner');
      expect((await get('/v1/states', `Bearer ${await token(m.idpSubject, medium.tenant.id)}`)).statusCode).toBe(200);
    } finally {
      await setStatus('active');
    }
  });

  it('цагийн бүс: байгууллагынх → өөрийн → буцаах; буруу нэр 400, бүртгэлд бичигдэхгүй', async () => {
    const v = user(medium, 'viewer');
    const auth = `Bearer ${await token(v.idpSubject, medium.tenant.id)}`;
    const put = (payload: object) =>
      app.inject({ method: 'PUT', url: '/v1/me/preferences', headers: { authorization: auth }, payload });
    const org = medium.tenant.timezone;
    const metric = { distance_unit: 'km', volume_unit: 'l' };
    const mine = async () => (await get('/v1/me', auth)).json<{ preferences: unknown }>().preferences;
    expect(await mine()).toEqual({ timezone: org, own_timezone: null, organization_timezone: org, language: 'mn', ...metric });
    try {
      const saved = await put({ timezone: 'Europe/Moscow' });
      expect(saved.statusCode).toBe(200);
      expect(saved.json()).toEqual({ timezone: 'Europe/Moscow', own_timezone: 'Europe/Moscow', organization_timezone: org, language: 'mn', ...metric });
      expect(await mine()).toEqual(saved.json());
      const quiet = (await get('/v1/me/notifications', auth)).json<{ timezone: string }>();
      expect(quiet.timezone).toBe('Europe/Moscow');
      for (const bad of [{ timezone: 'Mars/Base' }, { timezone: 'XYZ+7' }, { timezone: '' }, {}, { timezone: null, x: 1 }, { language: 'de' }, { language: null }, { distance_unit: 'ft' }, { volume_unit: null }]) {
        expect((await put(bad)).statusCode, JSON.stringify(bad)).toBe(400);
      }
      expect(await mine()).toEqual(saved.json());
      // Нэг талбар бичихэд бусад нь хэвээр.
      expect((await put({ distance_unit: 'mi' })).json()).toMatchObject({ timezone: 'Europe/Moscow', distance_unit: 'mi', volume_unit: 'l' });
      expect((await put({ volume_unit: 'gal' })).json()).toMatchObject({ distance_unit: 'mi', volume_unit: 'gal' });
    } finally {
      expect((await put({ timezone: null, ...metric })).json()).toMatchObject({ timezone: org, own_timezone: null, ...metric });
    }
    const log = await get('/v1/audit-log?object_type=user&limit=50', `Bearer ${await token(user(medium, 'owner').idpSubject, medium.tenant.id)}`);
    expect(JSON.stringify(log.json())).not.toMatch(/Moscow|distance_unit/);
  });

  it('харагч: бүлгийн хандалт, users.manage-гүй', async () => {
    const v = user(medium, 'viewer');
    const body = (await get('/v1/me', `Bearer ${await token(v.idpSubject, medium.tenant.id)}`)).json<{
      unit_access: string;
      permissions: string[];
      role: { builtin: string };
    }>();
    expect(body.unit_access).toBe('groups');
    expect(body.role.builtin).toBe('viewer');
    expect(body.permissions).not.toContain('users.manage');
  });

  it('өөр tenant-ийн хэрэглэгчийн sub + энэ tenant_id → 403 (tenant солих боломжгүй)', async () => {
    const t = await token(user(small, 'owner').idpSubject, medium.tenant.id);
    expect((await get('/v1/me', `Bearer ${t}`)).statusCode).toBe(403);
    const ghost = await token('00000000-0000-7000-8000-000000000000', small.tenant.id);
    expect((await get('/v1/me', `Bearer ${ghost}`)).statusCode).toBe(403);
    const noTenant = await token(user(small, 'owner').idpSubject, '00000000-0000-7000-8000-000000000000');
    expect((await get('/v1/me', `Bearer ${noTenant}`)).statusCode).toBe(403);
  });

  it('идэвхгүй хэрэглэгч → 403', async () => {
    const d = user(small, 'dispatcher');
    await owner.query("UPDATE users SET status = 'disabled' WHERE id = $1", [d.id]);
    try {
      expect((await get('/v1/me', `Bearer ${await token(d.idpSubject, small.tenant.id)}`)).statusCode).toBe(403);
    } finally {
      await owner.query("UPDATE users SET status = 'active' WHERE id = $1", [d.id]);
    }
  });

  it('ID token (typ=ID) access token болж ашиглагдахгүй', async () => {
    const t = await token(user(small, 'owner').idpSubject, small.tenant.id, { typ: 'ID' });
    expect((await get('/v1/me', `Bearer ${t}`)).statusCode).toBe(401);
  });
});
