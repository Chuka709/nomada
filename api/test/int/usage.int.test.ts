// Байгууллагын хэрэглээ (M09): ClickHouse-ийн багц + PostgreSQL → `reports` процесс → админ API.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { AdminAppModule } from '../../src/admin/admin-app.module';
import { ADMIN_ENV, loadAdminEnv } from '../../src/admin/admin-env';
import type { AdminUsageDay, AdminUsageTenant } from '../../src/admin/usage.controller';
import { NotifyDb } from '../../src/db/notify-db';
import { createPool } from '../../src/db/pool';
import { startReporter } from '../../src/reports/reporter';
import { loadReportsEnv } from '../../src/reports/reports-env';

const ISS = 'http://localhost:8180/realms/nomada-staff';
const T = '5d000000-0000-7000-8000-000000000001';
const QUIET = '5d000000-0000-7000-8000-000000000002';
const U = (n: number) => `5d000000-0000-7000-8000-0000000001${String(n).padStart(2, '0')}`;
const HOUR = 3_600_000;
/** Улаанбаатарын өнөөдрийн 00:00. */
const MIDNIGHT = Math.floor((Date.now() + 8 * HOUR) / (24 * HOUR)) * 24 * HOUR - 8 * HOUR;
const dayOf = (ms: number) => new Date(ms + 8 * HOUR).toISOString().slice(0, 10);

let owner: Pool;
let app: NestFastifyApplication;
let jwks: Server;
let pair: Awaited<ReturnType<typeof generateKeyPair>>;

async function get(url: string, sub = 'int-us-support'): Promise<{ status: number; body: unknown }> {
  const token = await new SignJWT({ typ: 'Bearer' })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject(sub)
    .setIssuer(ISS)
    .setAudience('gps-admin-api')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(pair.privateKey);
  const r = await app.getHttpAdapter().getInstance().inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
  return { status: r.statusCode, body: r.json() };
}
/** [машин, ирсэн цаг]. */
async function packets(list: [string, number][]): Promise<void> {
  const rows = list.map(([unit, at]) => `('${T}', '${unit}', fromUnixTimestamp64Milli(toInt64(${String(at)})), generateUUIDv4(), '1', 'teltonika', 'tcp', '00', 'g', 's', '', '')`);
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST',
    body: `INSERT INTO raw_packets (tenant_id, unit_id, received_at, packet_id, device_identifier, protocol, transport, payload_hex, gateway_instance, site,
             remote_address, trace_id) VALUES ${rows.join(',')}`,
    headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(await res.text());
}
/** `reports` процессыг асааж, нэг бүтэн тооцоо дуустал. */
async function collect(): Promise<void> {
  const r = await startReporter(
    loadReportsEnv({
      REPORTS_DATABASE_URL: inject('reportsUrl'), CLICKHOUSE_URL: inject('clickhouseUrl'), REPORTS_CLICKHOUSE_PASSWORD: 'gps_reports_ch_local',
      S3_ENDPOINT: inject('s3Url'), S3_CREATE_BUCKET: 'true', REPORTS_PORT: '0',
    }),
    () => undefined,
  );
  try {
    await vi.waitFor(async () => {
      const text = await (await fetch(`http://127.0.0.1:${String(r.port)}/metrics`)).text();
      expect(Number(/reports_usage_last_success_timestamp_seconds (\d+)/.exec(text)?.[1])).toBeGreaterThan(0);
    }, 30_000);
  } finally {
    await r.close();
  }
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await owner.query(`INSERT INTO tenants (id, name, unit_limit) VALUES ($1, 'Хэрэглээ тест', 5), ($2, 'Чимээгүй тест', 5)`, [T, QUIET]);
  await owner.query(`DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_admin_api') THEN
      CREATE ROLE gps_admin_api LOGIN PASSWORD 'int_test_admin_pw' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; END IF; END $$`);
  await owner.query('GRANT gps_platform TO gps_admin_api WITH INHERIT TRUE, SET FALSE');
  await owner.query(
    `INSERT INTO platform.staff (id, idp_subject, email, display_name, role)
     VALUES (gen_random_uuid(), 'int-us-support', 'support@us.test', 'Дэмжлэг', 'support'), (gen_random_uuid(), 'int-us-installer', 'installer@us.test', 'Суурилуулагч', 'installer')`,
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
  app = ref.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
}, 300_000);

afterAll(async () => {
  await app.close();
  await owner.query('DELETE FROM tenant_usage_days');
  // Шинэ байгууллагад модуль өөрөө нэмэгддэг: тестийн байгууллагыг бусад тест шиг үлдээнэ.
  await owner.end();
  jwks.closeAllConnections();
  await new Promise((r) => jwks.close(r));
});

describe('хэрэглээ', () => {
  it('багцыг Улаанбаатарын өдрөөр тоолно; дахин ажиллахад нэмэгдэхгүй, хожуу ирснийг нөхнө', async () => {
    await owner.query('DELETE FROM tenant_usage_days');
    await packets([[U(1), MIDNIGHT - 1], [U(1), MIDNIGHT - HOUR], [U(2), MIDNIGHT - 2 * HOUR], [U(1), MIDNIGHT], [U(1), MIDNIGHT - 5 * 24 * HOUR]]);
    await collect();
    const days = async () => ((await get(`/admin/v1/tenants/${T}/usage?days=7`)).body as { days: AdminUsageDay[] }).days;
    const first = await days();
    expect(first).toHaveLength(7);
    expect(first.at(-1)).toMatchObject({ day: dayOf(MIDNIGHT), messages: 1, units: 1 });
    expect(first.at(-2)).toMatchObject({ day: dayOf(MIDNIGHT - 1), messages: 3, units: 2, reports: 0, api_requests: 0 });
    expect(first.at(-6)).toMatchObject({ messages: 1 });

    await packets([[U(2), MIDNIGHT - 3 * HOUR]]);
    await collect();
    const second = await days();
    expect(second.at(-2)).toMatchObject({ messages: 4, units: 2 });
    expect(second.at(-6)).toMatchObject({ messages: 1 });
  });

  it('нэгтгэл: хэрэглээгүй байгууллага ч тэгтэй орно', async () => {
    const body = (await get('/admin/v1/usage?days=7')).body as { items: AdminUsageTenant[]; updated_at: string | null };
    expect(body.items.find((x) => x.tenant_id === T)).toEqual({
      tenant_id: T, name: 'Хэрэглээ тест', status: 'active', messages: 6, unit_days: 4, reports: 0, api_requests: 0,
      alert_emails: 0, alert_telegrams: 0, alert_pushes: 0, webhooks: 0,
    });
    expect(body.items.find((x) => x.tenant_id === QUIET)).toMatchObject({ messages: 0, unit_days: 0 });
    expect(Date.parse(body.updated_at ?? '')).toBeGreaterThan(Date.now() - 60_000);
  });

  it('өглөөний мэдээ (ADR-0050): `reports` машиныг ClickHouse-оос шалгаж дараалалд нэмнэ, `notify` авч илгээнэ', async () => {
    // Яг одоо 08 цаг болж байгаа бүс.
    const h = ((new Date().getUTCHours() - 8 + 36) % 24) - 12;
    const zone = `Etc/GMT${h >= 0 ? '+' : ''}${String(h)}`;
    const role = U(90);
    const who = U(91);
    await owner.query(`INSERT INTO roles (id, tenant_id, name) VALUES ($1, $2, 'Мэдээ')`, [role, T]);
    await owner.query(`INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES ($1, $2, 'positions.view')`, [T, role]);
    await owner.query(
      `INSERT INTO users (id, tenant_id, email, display_name, role_id, status, unit_access, timezone, morning_brief, morning_brief_at)
       VALUES ($1, $2, 'brief@us.test', 'Бат', $3, 'active', 'all', $4, true, now() - interval '3 days')`,
      [who, T, role, zone],
    );
    for (const [id, name] of [[U(41), 'Дуугүй'], [U(42), 'Ярьдаг']]) {
      await owner.query('INSERT INTO units (id, tenant_id, name) VALUES ($1, $2, $3)', [id, T, name]);
      await owner.query(
        `INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, installed_at) VALUES ($1, $2, $3, 'teltonika', now() - interval '9 days')`,
        [T, id, `us-${String(id).slice(-12)}`],
      );
    }
    await packets([[U(41), Date.now() - 30 * HOUR], [U(42), Date.now() - HOUR]]);
    await collect();
    expect((await owner.query('SELECT state, silent::text[] FROM morning_briefs WHERE user_id = $1', [who])).rows).toEqual([{ state: 'pending', silent: [U(41)] }]);

    const db = new NotifyDb({ connectionString: inject('notifyUrl'), role: 'gps_notify', max: 2, connectTimeoutMs: 10_000, statementTimeoutMs: 10_000 }, () => undefined);
    try {
      const [m, ...rest] = await db.claimBriefs(10);
      expect(rest).toEqual([]);
      expect(m).toMatchObject({ email: 'brief@us.test', chat_id: null, language: 'mn', content: { silent: { total: 1, machines: 1, units: ['Дуугүй'] } } });
      if (!m) throw new Error('алга');
      expect(await db.finishBrief(m, { ok: true, code: 250 })).toBe('sent');
      expect(await db.finishBrief(m, { ok: true, code: 250 })).toBe('stale');
    } finally {
      await db.close();
    }
  });

  it('эрхгүй ажилтан 403, буруу хугацаа 400, байхгүй байгууллага 404', async () => {
    expect((await get('/admin/v1/usage', 'int-us-installer')).status).toBe(403);
    expect((await get(`/admin/v1/tenants/${T}/usage`, 'int-us-installer')).status).toBe(403);
    expect((await get('/admin/v1/usage?days=0')).status).toBe(400);
    expect((await get('/admin/v1/usage?days=401')).status).toBe(400);
    expect((await get('/admin/v1/tenants/5d000000-0000-7000-8000-0000000000ff/usage')).status).toBe(404);
    expect((await get('/admin/v1/tenants/x/usage')).status).toBe(404);
  });
});
