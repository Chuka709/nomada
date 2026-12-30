// Админ API-ийн суурь (ADR-0016 1/4): ажилтны token, guard, сангийн login-ийн шалгалт.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, inject } from 'vitest';
import { AdminAppModule } from '../../src/admin/admin-app.module';
import { ADMIN_ENV, loadAdminEnv } from '../../src/admin/admin-env';

const ISS = 'http://localhost:8180/realms/nomada-staff';
const ADMIN_PW = 'int_test_admin_pw';
const ACTIVE = { id: 'd8000000-0000-7000-8000-000000000001', sub: 'int-staff-support' };
const DISABLED = { id: 'd8000000-0000-7000-8000-000000000002', sub: 'int-staff-disabled' };

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;

let pair: KeyPair;
let jwks: Server;
let jwksUrl: string;
let adminUrl: string;

async function startAdmin(databaseUrl: string): Promise<NestFastifyApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AdminAppModule] })
    .overrideProvider(ADMIN_ENV)
    .useValue(
      loadAdminEnv({ ADMIN_DATABASE_URL: databaseUrl, ADMIN_OIDC_ISSUER: ISS, ADMIN_OIDC_JWKS_URL: jwksUrl }),
    )
    .compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

function sign(claims: JWTPayload, opts: { sub: string; iss?: string; aud?: string }): Promise<string> {
  return new SignJWT({ typ: 'Bearer', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject(opts.sub)
    .setIssuer(opts.iss ?? ISS)
    .setAudience(opts.aud ?? 'gps-admin-api')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(pair.privateKey);
}

beforeAll(async () => {
  pair = await generateKeyPair('RS256');
  const body = JSON.stringify({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
  jwks = createServer((_, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(body);
  });
  await new Promise<void>((resolve) => jwks.listen(0, '127.0.0.1', resolve));
  jwksUrl = `http://127.0.0.1:${String((jwks.address() as AddressInfo).port)}/certs`;

  // scripts/dev/db-migrate.sh-ийн local login-той адил: зөвхөн gps_platform-ийн гишүүн (INHERIT).
  const owner = new Client({ connectionString: inject('ownerUrl') });
  await owner.connect();
  try {
    await owner.query(`DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_admin_api') THEN
          CREATE ROLE gps_admin_api LOGIN PASSWORD '${ADMIN_PW}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
        END IF; END $$`);
    await owner.query('GRANT gps_platform TO gps_admin_api WITH INHERIT TRUE, SET FALSE');
    await owner.query(
      `INSERT INTO platform.staff (id, idp_subject, email, display_name, role, status) VALUES
         ($1, $2, 'support@int.test', 'Дэмжлэг', 'support', 'active'),
         ($3, $4, 'off@int.test', 'Идэвхгүй', 'super_admin', 'disabled')`,
      [ACTIVE.id, ACTIVE.sub, DISABLED.id, DISABLED.sub],
    );
  } finally {
    await owner.end();
  }
  const u = new URL(inject('ownerUrl'));
  u.username = 'gps_admin_api';
  u.password = ADMIN_PW;
  adminUrl = u.toString();
});

afterAll(async () => {
  const owner = new Client({ connectionString: inject('ownerUrl') });
  await owner.connect();
  try {
    await owner.query('DELETE FROM platform.staff WHERE id = ANY($1::uuid[])', [[ACTIVE.id, DISABLED.id]]);
  } finally {
    await owner.end();
  }
  jwks.closeAllConnections();
  await new Promise((resolve) => jwks.close(resolve));
});

describe('админ API (ADR-0016)', () => {
  let app: NestFastifyApplication;
  beforeAll(async () => {
    app = await startAdmin(adminUrl);
  });
  afterAll(async () => {
    await app.close();
  });

  const get = async (token?: string) =>
    app
      .getHttpAdapter()
      .getInstance()
      .inject({ method: 'GET', url: '/admin/v1/me', headers: token ? { authorization: `Bearer ${token}` } : {} });

  it('healthz нэвтрэлтгүй', async () => {
    const res = await app.getHttpAdapter().getInstance().inject({ method: 'GET', url: '/admin/healthz' });
    expect(res.statusCode).toBe(200);
  });

  it('token-гүй → 401, staff realm', async () => {
    const res = await get();
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer realm="nomada-staff"');
  });

  it('идэвхтэй ажилтан → өөрийн үүрэг, эрх', async () => {
    const res = await get(await sign({}, { sub: ACTIVE.sub }));
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({
      staff_id: ACTIVE.id,
      email: 'support@int.test',
      display_name: 'Дэмжлэг',
      role: 'support',
      permissions: ['unknown_devices.view', 'unknown_devices.assign', 'devices.search', 'device_models.view', 'dlq.view', 'tenants.view', 'installations.manage', 'data_exports.send', 'support_tickets.manage', 'announcements.manage', 'flags.manage', 'support_view.start', 'billing.view'],
    });
  });

  it('идэвхгүй эсвэл бүртгэлгүй ажилтан → 403', async () => {
    expect((await get(await sign({}, { sub: DISABLED.sub }))).statusCode).toBe(403);
    expect((await get(await sign({}, { sub: 'int-nobody' }))).statusCode).toBe(403);
  });

  it('харилцагчийн token (gps realm, gps-api) → 401', async () => {
    const tenant = { tenant_id: '019b76e9-ea40-7ea1-8569-05cf5691a602' };
    const customer = await sign(tenant, { sub: ACTIVE.sub, iss: 'http://localhost:8180/realms/gps', aud: 'gps-api' });
    expect((await get(customer)).statusCode).toBe(401);
    // Зөв iss/aud-тай ч tenant_id claim-тай token — ажилтны token tenant-д уягдахгүй.
    expect((await get(await sign(tenant, { sub: ACTIVE.sub }))).statusCode).toBe(401);
  });
});

describe('админ API-ийн boot шалгалт', () => {
  it('харилцагчийн login (gps_api)-оор холбогдвол эхлэхгүй', async () => {
    // Postgres-т шууд (админ API шиг), харилцагчийн API-ийн login-оор.
    const app = new URL(inject('appUrl'));
    const direct = new URL(inject('ownerUrl'));
    direct.username = app.username;
    direct.password = app.password;
    await expect(startAdmin(direct.toString())).rejects.toThrow(/аюултай.*зөвхөн gps_platform-ийн гишүүн/);
  });

  it('эзэн (superuser)-ээр холбогдвол эхлэхгүй', async () => {
    await expect(startAdmin(inject('ownerUrl'))).rejects.toThrow(/superuser/);
  });

  it('харилцагчийн realm/audience-ийг тохиргоо хүлээж авахгүй', () => {
    const base = { ADMIN_DATABASE_URL: 'postgresql://x@127.0.0.1/gps' };
    expect(() => loadAdminEnv({ ...base, ADMIN_OIDC_ISSUER: 'http://localhost:8180/realms/gps' })).toThrow(/gps/);
    expect(() => loadAdminEnv({ ...base, ADMIN_OIDC_ISSUER: ISS, ADMIN_OIDC_AUDIENCE: 'gps-api' })).toThrow(
      /audience/,
    );
  });
});
