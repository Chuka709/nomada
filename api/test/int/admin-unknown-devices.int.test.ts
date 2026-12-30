// Танигдаагүй төхөөрөмжийн жагсаалт (ADR-0016 2/4): ClickHouse undecoded_packets + бүртгэлтэйг хасах + эрх.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AdminAppModule } from '../../src/admin/admin-app.module';
import { ADMIN_ENV, loadAdminEnv } from '../../src/admin/admin-env';

const ISS = 'http://localhost:8180/realms/nomada-staff';
const ADMIN_PW = 'int_test_admin_pw';
const CH_ADMIN_PW = 'gps_admin_ch_local'; // infra/local/clickhouse/users.d/gps-admin.xml (зөвхөн local/тест)
const STAFF = {
  support: { id: 'd9000000-0000-7000-8000-000000000001', sub: 'int-ud-support', role: 'support' },
  finance: { id: 'd9000000-0000-7000-8000-000000000002', sub: 'int-ud-finance', role: 'finance' },
  installer: { id: 'd9000000-0000-7000-8000-000000000003', sub: 'int-ud-installer', role: 'installer' },
} as const;
const TENANT = 'd9000000-0000-7000-8000-0000000000a1';
const UNIT = 'd9000000-0000-7000-8000-0000000001a1';
const UNIT2 = 'd9000000-0000-7000-8000-0000000002a1';
// Бусад тестийн танигчтай давхцахгүй.
const UNKNOWN = '869100000000001';
const OLD = '869100000000002';
const REGISTERED = '869100000000003';
const DECODE_ERR = '869100000000004';

let pair: Awaited<ReturnType<typeof generateKeyPair>>;
let jwks: Server;
let jwksUrl: string;
let adminUrl: string;

async function chExec(sql: string, body?: string): Promise<void> {
  const url = new URL(inject('clickhouseUrl'));
  url.searchParams.set('database', 'gps');
  url.searchParams.set('query', sql);
  const res = await fetch(url, {
    method: 'POST',
    body: body ?? '',
    headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`ClickHouse: ${await res.text()}`);
}

function packet(id: string, reason: string, protocol: string, ago: number, n: number, extra = {}): string {
  const at = new Date(Date.now() - ago).toISOString().replace('T', ' ').replace('Z', '');
  return JSON.stringify({
    device_identifier: id,
    received_at: at,
    packet_id: `d9100000-0000-7000-8000-${String(n).padStart(12, '0')}`,
    reason,
    protocol,
    remote_address: `10.0.0.${String(n)}:5000`,
    ...extra,
  });
}

async function startAdmin(env: Record<string, string> = {}): Promise<NestFastifyApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AdminAppModule] })
    .overrideProvider(ADMIN_ENV)
    .useValue(
      loadAdminEnv({
        ADMIN_DATABASE_URL: adminUrl,
        ADMIN_OIDC_ISSUER: ISS,
        ADMIN_OIDC_JWKS_URL: jwksUrl,
        ADMIN_CLICKHOUSE_URL: inject('clickhouseUrl'),
        ADMIN_CLICKHOUSE_PASSWORD: CH_ADMIN_PW,
        ...env,
      }),
    )
    .compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

async function staffToken(sub: string): Promise<string> {
  return new SignJWT({ typ: 'Bearer' })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject(sub)
    .setIssuer(ISS)
    .setAudience('gps-admin-api')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(pair.privateKey);
}

async function get(app: NestFastifyApplication, url: string, sub: string) {
  const headers = { authorization: `Bearer ${await staffToken(sub)}` };
  return app.getHttpAdapter().getInstance().inject({ method: 'GET', url, headers });
}

async function post(app: NestFastifyApplication, url: string, sub: string, payload: Record<string, unknown>) {
  const headers = { authorization: `Bearer ${await staffToken(sub)}` };
  return app.getHttpAdapter().getInstance().inject({ method: 'POST', url, headers, payload });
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

  const owner = new Client({ connectionString: inject('ownerUrl') });
  await owner.connect();
  try {
    await owner.query(`DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_admin_api') THEN
          CREATE ROLE gps_admin_api LOGIN PASSWORD '${ADMIN_PW}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
        END IF; END $$`);
    await owner.query('GRANT gps_platform TO gps_admin_api WITH INHERIT TRUE, SET FALSE');
    for (const s of Object.values(STAFF)) {
      await owner.query(
        `INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES ($1, $2, $3, 'x', $4)`,
        [s.id, s.sub, `${s.role}@ud.test`, s.role],
      );
    }
    await owner.query(`INSERT INTO tenants (id, name, unit_limit) VALUES ($1, 'UD tenant', 10)`, [TENANT]);
    await owner.query(`INSERT INTO units (id, tenant_id, name) VALUES ($1, $3, 'UD машин'), ($2, $3, 'UD хоосон')`, [
      UNIT,
      UNIT2,
      TENANT,
    ]);
    await owner.query(
      `INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol) VALUES ($1, $2, $3, 'teltonika')`,
      [TENANT, UNIT, REGISTERED],
    );
  } finally {
    await owner.end();
  }
  const u = new URL(inject('ownerUrl'));
  u.username = 'gps_admin_api';
  u.password = ADMIN_PW;
  adminUrl = u.toString();

  const h = 3_600_000;
  const mended = packet(DECODE_ERR, 'parse_error', 'ruptela', 2 * h, 7, { tenant_id: TENANT, unit_id: UNIT });
  await chExec(
    'INSERT INTO undecoded_packets FORMAT JSONEachRow',
    [
      packet(UNKNOWN, 'unknown_device', 'teltonika', 48 * h, 1),
      packet(UNKNOWN, 'unknown_device', 'teltonika', 2 * h, 2),
      packet(UNKNOWN, 'unknown_device', 'teltonika', 1 * h, 3),
      packet(UNKNOWN, 'unknown_device', 'teltonika', 1 * h, 3), // sink-ийн давталт — тоолохгүй
      packet(OLD, 'unknown_device', 'gt06', 10 * 24 * h, 4),
      packet(REGISTERED, 'unknown_device', 'teltonika', 3 * h, 5),
      packet(DECODE_ERR, 'decode_error', 'teltonika', 1 * h, 6, {
        tenant_id: TENANT,
        unit_id: UNIT,
        payload_hex: '000000000000000f08010000',
        detail: 'crc',
      }),
      // Нөхсөн пакет: эх мөр ба resolved_at-тай хуулбар нь зэрэг байна.
      mended,
      JSON.stringify({
        ...(JSON.parse(mended) as object),
        resolved_at: new Date().toISOString().replace('T', ' ').replace('Z', ''),
      }),
      packet(DECODE_ERR, 'parse_error', 'ruptela', 2 * h, 8, { tenant_id: TENANT, unit_id: UNIT }),
    ].join('\n'),
  );
});

afterAll(async () => {
  await chExec(`DELETE FROM undecoded_packets WHERE device_identifier LIKE '8691000000000%'`);
  const owner = new Client({ connectionString: inject('ownerUrl') });
  await owner.connect();
  try {
    // platform.staff-ийг устгахгүй: аудит (зөвхөн нэмэгддэг) түүн рүү заадаг.
    await owner.query('DELETE FROM devices WHERE tenant_id = $1', [TENANT]);
    await owner.query('DELETE FROM outbox WHERE tenant_id = $1', [TENANT]);
    await owner.query('DELETE FROM units WHERE tenant_id = $1', [TENANT]);
    await owner.query('DELETE FROM tenants WHERE id = $1', [TENANT]);
  } finally {
    await owner.end();
  }
  jwks.closeAllConnections();
  await new Promise((resolve) => jwks.close(resolve));
});

describe('GET /admin/v1/unknown-devices', () => {
  let app: NestFastifyApplication;
  beforeAll(async () => {
    app = await startAdmin();
  });
  afterAll(async () => {
    await app.close();
  });

  it('танигдаагүйг жагсаана, бүртгэлтэй ба decode алдааг хасна', async () => {
    const res = await get(app, '/admin/v1/unknown-devices', STAFF.support.sub);
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: { identifier: string }[]; truncated: boolean }>();
    expect(body.truncated).toBe(false);
    expect(body.items).toEqual([
      {
        identifier: UNKNOWN,
        protocol: 'teltonika',
        last_address: '10.0.0.3:5000',
        first_seen: expect.any(String) as string,
        last_seen: expect.any(String) as string,
        attempts: 3,
      },
    ]);
  });

  it('since_days, protocol шүүлтүүр', async () => {
    const all = await get(app, '/admin/v1/unknown-devices?since_days=30', STAFF.support.sub);
    expect(all.json<{ items: { identifier: string }[] }>().items.map((i) => i.identifier)).toEqual([UNKNOWN, OLD]);
    const gt06 = await get(app, '/admin/v1/unknown-devices?since_days=30&protocol=gt06', STAFF.support.sub);
    expect(gt06.json<{ items: { identifier: string }[] }>().items.map((i) => i.identifier)).toEqual([OLD]);
  });

  it('буруу параметр → 400, эрхгүй үүрэг → 403', async () => {
    expect((await get(app, '/admin/v1/unknown-devices?since_days=31', STAFF.support.sub)).statusCode).toBe(400);
    expect((await get(app, '/admin/v1/unknown-devices?protocol=GT06', STAFF.support.sub)).statusCode).toBe(400);
    expect((await get(app, '/admin/v1/unknown-devices', STAFF.finance.sub)).statusCode).toBe(403);
  });
});

describe('POST /admin/v1/unknown-devices/{identifier}/assign', () => {
  let app: NestFastifyApplication;
  beforeAll(async () => {
    app = await startAdmin();
  });
  afterAll(async () => {
    await app.close();
  });
  const url = `/admin/v1/unknown-devices/${UNKNOWN}/assign`;
  const body = { tenant_id: TENANT, unit_id: UNIT2, model_id: 'teltonika-fmb920', reason: 'тасалбар #42' };

  it('эрхгүй үүрэг (installer, finance) → 403', async () => {
    expect((await post(app, url, STAFF.installer.sub, body)).statusCode).toBe(403);
    expect((await post(app, url, STAFF.finance.sub, body)).statusCode).toBe(403);
  });

  it('буруу оролт → 400, өөр tenant-ийн машин → 404', async () => {
    expect((await post(app, url, STAFF.support.sub, { ...body, reason: undefined })).statusCode).toBe(400);
    expect((await post(app, url, STAFF.support.sub, { ...body, protocol: 'gt06' })).statusCode).toBe(400);
    expect((await post(app, '/admin/v1/unknown-devices/bad!id/assign', STAFF.support.sub, body)).statusCode).toBe(400);
    const other = { ...body, tenant_id: 'd9000000-0000-7000-8000-0000000000ff' };
    expect((await post(app, url, STAFF.support.sub, other)).statusCode).toBe(404);
  });

  it('support ононо → жагсаалтаас гарна, аудит бичигдэнэ; давтвал 409', async () => {
    const res = await post(app, url, STAFF.support.sub, body);
    expect(res.statusCode).toBe(201);
    const { device_id } = res.json<{ device_id: string }>();
    const list = await get(app, '/admin/v1/unknown-devices', STAFF.support.sub);
    expect(list.json<{ items: unknown[] }>().items).toEqual([]);

    const owner = new Client({ connectionString: inject('ownerUrl') });
    await owner.connect();
    try {
      const { rows } = await owner.query<{ a: string }>(
        `SELECT action || '|' || staff_id || '|' || reason || '|' || (after ->> 'device_id') AS a
           FROM platform.audit_log WHERE object_id = $1`,
        [UNKNOWN],
      );
      expect(rows.map((r) => r.a)).toEqual([`unknown_device.assign|${STAFF.support.id}|тасалбар #42|${device_id}`]);
      const reg = await owner.query(`SELECT 1 FROM outbox WHERE topic = 'device.registry' AND message_key = $1`, [
        UNKNOWN,
      ]);
      expect(reg.rowCount).toBe(1);
    } finally {
      await owner.end();
    }
    expect((await post(app, url, STAFF.support.sub, { ...body, unit_id: UNIT })).statusCode).toBe(409);
  });
});

describe('GET /admin/v1/undecoded (DLQ)', () => {
  let app: NestFastifyApplication;
  beforeAll(async () => {
    app = await startAdmin();
  });
  afterAll(async () => {
    await app.close();
  });

  it('summary: шалтгаан/протоколоор тоо, байтгүй; installer → 403', async () => {
    expect((await get(app, '/admin/v1/undecoded/summary', STAFF.installer.sub)).statusCode).toBe(403);
    const res = await get(app, '/admin/v1/undecoded/summary', STAFF.support.sub);
    expect(res.statusCode).toBe(200);
    const items = res.json<{ items: { reason: string; protocol: string; packets: number; devices: number }[] }>().items;
    const err = items.find((i) => i.reason === 'decode_error' && i.protocol === 'teltonika');
    expect(err?.packets).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(items)).not.toContain('payload');
    expect(items.find((i) => i.protocol === 'ruptela')).toMatchObject({ packets: 2, resolved: 1, devices: 1 });
  });

  it('packets: identifier заавал; түүхий байт + tenant, аудит бичигдэнэ', async () => {
    expect((await get(app, '/admin/v1/undecoded/packets', STAFF.support.sub)).statusCode).toBe(400);
    expect((await get(app, `/admin/v1/undecoded/packets?identifier=${DECODE_ERR}`, STAFF.installer.sub)).statusCode).toBe(
      403,
    );
    const res = await get(app, `/admin/v1/undecoded/packets?identifier=${DECODE_ERR}`, STAFF.support.sub);
    expect(res.statusCode).toBe(200);
    const [p] = res.json<{ items: { payload_hex: string; tenant_id: string | null; reason: string }[] }>().items;
    expect(p).toMatchObject({ payload_hex: '000000000000000f08010000', tenant_id: TENANT, reason: 'decode_error' });
    const both = await get(app, `/admin/v1/undecoded/packets?identifier=${DECODE_ERR}&protocol=ruptela`, STAFF.support.sub);
    const times = both.json<{ items: { resolved_at: string | null }[] }>().items.map((i) => i.resolved_at !== null);
    expect(times.toSorted()).toEqual([false, true]);
    const unknown = await get(app, `/admin/v1/undecoded/packets?identifier=${UNKNOWN}&limit=1`, STAFF.support.sub);
    expect(unknown.json<{ items: { tenant_id: string | null }[] }>().items[0]?.tenant_id).toBeNull();

    const owner = new Client({ connectionString: inject('ownerUrl') });
    await owner.connect();
    try {
      const { rows } = await owner.query<{ t: string | null; s: string }>(
        `SELECT tenant_id::text AS t, staff_id::text AS s FROM platform.audit_log
          WHERE action = 'dlq.read' AND object_id = $1`,
        [DECODE_ERR],
      );
      expect(rows).toEqual([
        { t: TENANT, s: STAFF.support.id },
        { t: TENANT, s: STAFF.support.id },
      ]);
    } finally {
      await owner.end();
    }
  });
});

describe('ClickHouse-ийн эрхийн шалгалт', () => {
  it('өргөн эрхтэй хэрэглэгч (харилцагчийн gps) → 503, асуулга ажиллахгүй', async () => {
    const app = await startAdmin({ ADMIN_CLICKHOUSE_USER: 'gps', ADMIN_CLICKHOUSE_PASSWORD: 'gps_ch_test' });
    try {
      expect((await get(app, '/admin/v1/unknown-devices', STAFF.support.sub)).statusCode).toBe(503);
    } finally {
      await app.close();
    }
  });
});

describe('төхөөрөмж хайх, загварын сан (ADR-0045)', () => {
  let app: NestFastifyApplication;
  beforeAll(async () => {
    app = await startAdmin();
  });
  afterAll(async () => {
    await app.close();
  });
  const search = (sub: string, payload: Record<string, unknown>) => post(app, '/admin/v1/devices/search', sub, payload);

  it('байгууллага заахгүйгээр олно; байршил буцаахгүй', async () => {
    const res = await search(STAFF.support.sub, { query: ` ${REGISTERED.slice(0, 6)} ${REGISTERED.slice(6)} ` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toEqual({
      truncated: false,
      items: [
        {
          id: expect.any(String) as string,
          tenant_id: TENANT,
          tenant_name: 'UD tenant',
          tenant_status: 'active',
          unit_id: UNIT,
          unit_name: 'UD машин',
          plate_number: null,
          unit_status: 'active',
          device_identifier: REGISTERED,
          protocol: 'teltonika',
          model: null,
          sim_phone: null,
          sim_iccid: null,
          sim_operator: null,
          installed_at: expect.any(String) as string,
          removed_at: null,
        },
      ],
    });
  });

  it('богино, буруу оролт → 400; эрхгүй үүрэг → 403', async () => {
    expect((await search(STAFF.support.sub, { query: '123' })).statusCode).toBe(400);
    expect((await search(STAFF.support.sub, {})).statusCode).toBe(400);
    expect((await search(STAFF.support.sub, { query: '12345', tenant_id: TENANT })).statusCode).toBe(400);
    expect((await search(STAFF.finance.sub, { query: REGISTERED })).statusCode).toBe(403);
    expect((await search(STAFF.installer.sub, { query: REGISTERED })).statusCode).toBe(403);
  });

  it('загварын санг суурилуулагч үзнэ, санхүү үзэхгүй', async () => {
    const res = await get(app, '/admin/v1/device-models', STAFF.installer.sub);
    expect(res.statusCode).toBe(200);
    const { items } = res.json<{ items: { id: string; port: number; devices: number; commands: Record<string, string> }[] }>();
    expect(items.find((m) => m.id === 'teltonika-fmb920')).toMatchObject({ port: 5027, commands: { version: 'getver' } });
    expect((await get(app, '/admin/v1/device-models', STAFF.finance.sub)).statusCode).toBe(403);
  });
});
