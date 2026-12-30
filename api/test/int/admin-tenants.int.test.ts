// Харилцагчийн удирдлага (M09): /admin/v1/tenants — эрх, үүсгэх, лимит/блок, аудит, unit_limit-ийн мөрдөлт.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PERMISSIONS } from '../../src/access/builtin-roles';
import { AdminAppModule } from '../../src/admin/admin-app.module';
import { ADMIN_ENV, loadAdminEnv } from '../../src/admin/admin-env';
import { type FakeIdp, startFakeIdp } from './helpers/fake-idp';

const ISS = 'http://localhost:8180/realms/nomada-staff';
const ADMIN_PW = 'int_test_admin_pw';
const STAFF = {
  super: { id: 'da000000-0000-7000-8000-000000000001', sub: 'int-tn-super', role: 'super_admin' },
  finance: { id: 'da000000-0000-7000-8000-000000000002', sub: 'int-tn-finance', role: 'finance' },
  support: { id: 'da000000-0000-7000-8000-000000000003', sub: 'int-tn-support', role: 'support' },
  installer: { id: 'da000000-0000-7000-8000-000000000004', sub: 'int-tn-installer', role: 'installer' },
} as const;

let pair: Awaited<ReturnType<typeof generateKeyPair>>;
let jwks: Server;
let jwksUrl: string;
let adminUrl: string;
let app: NestFastifyApplication;
let idp: FakeIdp;
const created: string[] = [];

async function call(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, sub: string, payload?: Record<string, unknown>) {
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

async function owner<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: inject('ownerUrl') });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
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

  await owner(async (c) => {
    await c.query(`DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_admin_api') THEN
          CREATE ROLE gps_admin_api LOGIN PASSWORD '${ADMIN_PW}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
        END IF; END $$`);
    await c.query('GRANT gps_platform TO gps_admin_api WITH INHERIT TRUE, SET FALSE');
    for (const s of Object.values(STAFF)) {
      await c.query(
        `INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES ($1, $2, $3, 'x', $4)`,
        [s.id, s.sub, `${s.role}@tn.test`, s.role],
      );
    }
  });
  const u = new URL(inject('ownerUrl'));
  u.username = 'gps_admin_api';
  u.password = ADMIN_PW;
  adminUrl = u.toString();

  idp = await startFakeIdp('user');
  const moduleRef = await Test.createTestingModule({ imports: [AdminAppModule] })
    .overrideProvider(ADMIN_ENV)
    .useValue(
      loadAdminEnv({
        ADMIN_DATABASE_URL: adminUrl,
        ADMIN_OIDC_ISSUER: ISS,
        ADMIN_OIDC_JWKS_URL: jwksUrl,
        ADMIN_USER_OIDC_ISSUER: idp.env['USER_IDP_REALM_URL'],
        ADMIN_USER_IDP_CLIENT_SECRET: idp.env['USER_IDP_CLIENT_SECRET'],
      }),
    )
    .compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});

afterAll(async () => {
  await app.close();
  await idp.close();
  // platform.staff ба аудитыг үлдээнэ (аудит зөвхөн нэмэгддэг, staff руу заадаг).
  await owner(async (c) => {
    for (const table of ['units', 'users', 'roles']) await c.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, [created]);
    await c.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [created]);
  });
  jwks.closeAllConnections();
  await new Promise((resolve) => jwks.close(resolve));
});

describe('/admin/v1/tenants', () => {
  it('эрх: installer жагсаахгүй, support/finance үүсгэхгүй, support засахгүй', async () => {
    expect((await call('GET', '/admin/v1/tenants', STAFF.installer.sub)).statusCode).toBe(403);
    const body = { name: 'TN', unit_limit: 5, modules: [], reason: 'гэрээ #1' };
    expect((await call('POST', '/admin/v1/tenants', STAFF.support.sub, body)).statusCode).toBe(403);
    expect((await call('POST', '/admin/v1/tenants', STAFF.finance.sub, body)).statusCode).toBe(403);
    const seeded = '019b76e9-ea40-7ea1-8569-05cf5691a602';
    const patch = { unit_limit: 999, reason: 'туршилт' };
    expect((await call('PATCH', `/admin/v1/tenants/${seeded}`, STAFF.support.sub, patch)).statusCode).toBe(403);
  });

  it('буруу оролт → 400; байхгүй → 404', async () => {
    expect((await call('POST', '/admin/v1/tenants', STAFF.super.sub, { name: 'x', unit_limit: 1 })).statusCode).toBe(400);
    const badTz = { name: 'x', unit_limit: 1, timezone: 'Mars/Base', modules: [], reason: 'гэрээ' };
    expect((await call('POST', '/admin/v1/tenants', STAFF.super.sub, badTz)).statusCode).toBe(400);
    const noField = { reason: 'юу ч биш' };
    const missing = '/admin/v1/tenants/da000000-0000-7000-8000-0000000000ff';
    expect((await call('PATCH', missing, STAFF.finance.sub, noField)).statusCode).toBe(400);
    expect((await call('PATCH', missing, STAFF.finance.sub, { unit_limit: 1, reason: 'нэмэх' })).statusCode).toBe(404);
    expect((await call('PATCH', '/admin/v1/tenants/not-a-uuid', STAFF.finance.sub, noField)).statusCode).toBe(404);
  });

  it('үүсгэх → жагсаалтад; лимит сан дээр мөрдөгдөнө; блок + аудит', async () => {
    const res = await call('POST', '/admin/v1/tenants', STAFF.super.sub, {
      name: ' TN тест ',
      unit_limit: 1,
      modules: ['reports'],
      reason: 'гэрээ #77',
    });
    expect(res.statusCode).toBe(201);
    const { id } = res.json<{ id: string }>();
    created.push(id);

    const list = await call('GET', '/admin/v1/tenants', STAFF.support.sub);
    expect(list.statusCode).toBe(200);
    const row = list.json<{ items: Record<string, unknown>[] }>().items.find((t) => t.id === id);
    expect(row).toMatchObject({ name: 'TN тест', status: 'active', unit_limit: 1, units: 0, timezone: 'Asia/Ulaanbaatar' });

    // Харилцагчийн апп (gps_app) лимитээс давж unit үүсгэж чадахгүй.
    const insert = async (c: Client, name: string) => {
      await c.query('BEGIN');
      try {
        await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [id]);
        await c.query('SET LOCAL ROLE gps_app');
        await c.query('INSERT INTO units (tenant_id, name) VALUES ($1, $2)', [id, name]);
        await c.query('COMMIT');
        return 'ok';
      } catch (err) {
        await c.query('ROLLBACK');
        return (err as { code?: string }).code;
      }
    };
    expect(await owner((c) => insert(c, 'U1'))).toBe('ok');
    expect(await owner((c) => insert(c, 'U2'))).toBe('23514');

    const patch = { unit_limit: 2, status: 'soft_blocked', reason: 'төлбөр хоцорсон' };
    expect((await call('PATCH', `/admin/v1/tenants/${id}`, STAFF.finance.sub, patch)).statusCode).toBe(204);
    expect(await owner((c) => insert(c, 'U2'))).toBe('ok');

    const audit = await owner(async (c) =>
      (
        await c.query<{ a: string }>(
          `SELECT action || '|' || staff_id || '|' || coalesce(after ->> 'status', '-') AS a
             FROM platform.audit_log WHERE tenant_id = $1 ORDER BY id`,
          [id],
        )
      ).rows.map((r) => r.a),
    );
    expect(audit).toEqual([`tenant.create|${STAFF.super.id}|-`, `tenant.update|${STAFF.finance.id}|soft_blocked`]);
    // Админ вэбийн дэлгэрэнгүй: энэ сард тоологдсон машин, шалтгаантай түүх, хуудаслалт.
    const url = `/admin/v1/tenants/${id}`;
    const detail = await call('GET', url, STAFF.finance.sub);
    expect(detail.json()).toMatchObject({ name: 'TN тест', units: 2, owners: [], months: [{ units: 2 }] });
    const first = (await call('GET', `${url}/history?limit=1`, STAFF.support.sub)).json<{ items: Record<string, unknown>[]; next_before: string }>();
    expect(first.items).toMatchObject([
      { action: 'tenant.update', staff_name: 'x', reason: 'төлбөр хоцорсон', before: { unit_limit: 1 }, after: { unit_limit: 2 } },
    ]);
    const rest = await call('GET', `${url}/history?before=${first.next_before}`, STAFF.support.sub);
    expect(rest.json()).toMatchObject({ items: [{ action: 'tenant.create' }], next_before: null });
    expect((await call('GET', `${url}/history?before=x`, STAFF.support.sub)).statusCode).toBe(400);
    for (const u of [url, `${url}/history`]) expect((await call('GET', u, STAFF.installer.sub)).statusCode).toBe(403);
    expect((await call('GET', '/admin/v1/tenants/da000000-0000-7000-8000-0000000000ff', STAFF.support.sub)).statusCode).toBe(404);

    // Дүрмийн ачааллын хязгаар: үндсэн → тусгай → буцаах; шалтгаантай түүх.
    const limit = `${url}/rule-limit`;
    expect(detail.json()).toMatchObject({ rule_load: { cost: 0, limit: 1000, custom: false, rules: 0 } });
    expect((await call('PUT', limit, STAFF.support.sub, { limit: 5, reason: 'шалтгаан' })).statusCode).toBe(403);
    expect((await call('PUT', limit, STAFF.finance.sub, { limit: -1, reason: 'шалтгаан' })).statusCode).toBe(400);
    expect((await call('PUT', limit, STAFF.finance.sub, { limit: 5 })).statusCode).toBe(400);
    expect((await call('PUT', limit, STAFF.finance.sub, { limit: 5, reason: 'шалтгаан' })).statusCode).toBe(204);
    expect((await call('GET', url, STAFF.support.sub)).json()).toMatchObject({ rule_load: { limit: 5, custom: true } });
    expect((await call('PUT', limit, STAFF.finance.sub, { limit: null, reason: 'буцаав' })).statusCode).toBe(204);
    expect((await call('GET', url, STAFF.support.sub)).json()).toMatchObject({ rule_load: { limit: 1000, custom: false } });
    expect((await call('GET', `${url}/history?limit=1`, STAFF.support.sub)).json()).toMatchObject({
      items: [{ action: 'tenant.rule_limit', reason: 'буцаав', before: { rule_cost_limit: 5 }, after: { rule_cost_limit: null } }],
    });

    // Харилцагчийн үйлдлийн бүртгэлд: «дэмжлэг», ажилтны нэр, шалтгаангүй.
    const theirs = await owner(async (c) =>
      (
        await c.query<{ a: string }>(
          `SELECT concat_ws('|', actor_kind, actor_id, actor_name, action, changes -> 'status' ->> 'new') AS a
             FROM audit_log WHERE tenant_id = $1 AND object_type = 'tenant' ORDER BY id`,
          [id],
        )
      ).rows.map((r) => r.a),
    );
    expect(theirs).toEqual(['support|create|active', 'support|update|soft_blocked']);
  });

  it('утсаа гээсэн эзэн: зөвхөн super_admin, шалтгаантай; апп салж, гарч, холбоос очно; байгууллагын бүртгэлд', async () => {
    const { id } = (await call('POST', '/admin/v1/tenants', STAFF.super.sub, { name: 'TN утас', unit_limit: 1, modules: [], reason: 'гэрээ #79' })).json<{ id: string }>();
    created.push(id);
    expect((await call('POST', `/admin/v1/tenants/${id}/owner`, STAFF.super.sub, { email: 'lost@tn.test', name: 'Бат', reason: 'гэрээ #79' })).statusCode).toBe(201);
    const u = [...idp.users.values()].find((x) => x.username === 'lost@tn.test');
    if (!u) throw new Error('эзэн алга');
    Object.assign(u, { otp: true, requiredActions: [], links: [] });
    const reset = (email = 'lost@tn.test', who: string = STAFF.super.sub, reason = 'утсаар баталсан', tenant = id) =>
      call('POST', `/admin/v1/tenants/${tenant}/owner/reset-mfa`, who, { email, reason });
    expect((await reset(undefined, STAFF.support.sub)).statusCode).toBe(403);
    expect((await reset(undefined, undefined, '')).statusCode).toBe(400);
    expect((await reset('other@tn.test')).statusCode).toBe(404);
    expect((await reset(undefined, undefined, undefined, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    expect(u).toMatchObject({ otp: true, logouts: 0 });
    idp.down = true;
    expect((await reset()).statusCode).toBe(503);
    idp.down = false;
    idp.mailDown = true;
    expect((await reset()).json()).toEqual({ email_sent: false });
    idp.mailDown = false;
    Object.assign(u, { otp: true, requiredActions: [], logouts: 0 });
    expect((await reset()).json()).toEqual({ email_sent: true });
    expect(u).toMatchObject({ otp: false, logouts: 1, requiredActions: ['CONFIGURE_TOTP'], links: [['UPDATE_PASSWORD', 'CONFIGURE_TOTP']] });
    const log = await owner(async (c) => (await c.query<{ k: string; n: string }>(
      `SELECT actor_kind AS k, changes->'mfa_reset'->>'new' AS n FROM audit_log WHERE tenant_id = $1 AND changes ? 'mfa_reset' ORDER BY id DESC LIMIT 1`, [id])).rows);
    expect(log).toEqual([{ k: 'support', n: 'утсаар баталсан' }]);
    idp.users.clear();
  });

  it('анхны эзэн: зөвхөн super_admin; үүрэгтэй нь үүсэж, хоёр шатлалттай урина; буруу хаягийг солино; эзэнтэйд хаалттай', async () => {
    const { id } = (await call('POST', '/admin/v1/tenants', STAFF.super.sub, { name: 'TN эзэн', unit_limit: 1, modules: [], reason: 'гэрээ #78' })).json<{ id: string }>();
    created.push(id);
    const invite = (email: string, who: string = STAFF.super.sub) =>
      call('POST', `/admin/v1/tenants/${id}/owner`, who, { email, name: 'Бат', reason: 'гэрээ #78' });
    expect((await invite('a@tn.test', STAFF.support.sub)).statusCode).toBe(403);
    expect((await invite('буруу')).statusCode).toBe(400);
    idp.down = true;
    expect((await invite('a@tn.test')).statusCode).toBe(503);
    idp.down = false;
    // Тасарсныг дахин дуудахад гүйцнэ; хаягаа зассан бол өмнөх бүртгэл Keycloak-аас ч арилна.
    expect((await invite('A@tn.test')).json()).toMatchObject({ email_sent: true });
    expect((await invite('b@tn.test')).statusCode).toBe(201);
    const both = ['UPDATE_PASSWORD', 'CONFIGURE_TOTP'];
    expect([...idp.users.values()]).toMatchObject([
      { username: 'b@tn.test', requiredActions: both, links: [both], attributes: { tenant_id: [id], organization: ['TN эзэн'] } },
    ]);
    const rows = await owner(async (c) =>
      (
        await c.query<Record<string, unknown>>(
          `SELECT u.email, u.unit_access, r.builtin, u.idp_subject,
                  (SELECT count(*)::int FROM roles x WHERE x.tenant_id = u.tenant_id) AS roles,
                  (SELECT count(*)::int FROM role_permissions x WHERE x.role_id = r.id) AS permissions
             FROM users u JOIN roles r ON r.id = u.role_id WHERE u.tenant_id = $1`,
          [id],
        )
      ).rows,
    );
    expect(rows).toEqual([
      { email: 'b@tn.test', unit_access: 'all', builtin: 'owner', idp_subject: [...idp.users.keys()][0], roles: 6, permissions: PERMISSIONS.length },
    ]);
    const owners = async () => (await call('GET', `/admin/v1/tenants/${id}`, STAFF.support.sub)).json<{ owners: unknown }>().owners;
    expect(await owners()).toEqual([{ name: 'Бат', email: 'b@tn.test', status: 'active', joined: false }]);
    await owner((c) => c.query('UPDATE users SET last_seen_at = now() WHERE tenant_id = $1', [id]));
    expect(await owners()).toMatchObject([{ joined: true }]);
    expect((await invite('c@tn.test')).statusCode).toBe(409);
  });

  it('модуль, үнэ, хүсэлт: эрх, батлах, татгалзах, гэрээний үнэ', async () => {
    const { id } = (
      await call('POST', '/admin/v1/tenants', STAFF.super.sub, { name: 'TN модуль', unit_limit: 5, modules: ['reports'], reason: 'гэрээ #79' })
    ).json<{ id: string }>();
    created.push(id);
    type Item = { item: string; enabled: boolean; ends_on: string | null; price: { basis: string; amount: number; contract: boolean } | null };
    const base = `/admin/v1/tenants/${id}`;
    const state = async (m: string) => (await call('GET', `${base}/modules`, STAFF.support.sub)).json<{ items: Item[] }>().items.find((i) => i.item === m);
    expect(await state('reports')).toMatchObject({ enabled: true, ends_on: null });
    expect(await state('alerts')).toMatchObject({ enabled: false });

    // Харах: дэмжлэг, санхүү; өөрчлөх: санхүү.
    expect((await call('GET', '/admin/v1/prices', STAFF.installer.sub)).statusCode).toBe(403);
    const month = `${String(new Date().getUTCFullYear() + 1)}-06`;
    const price = { basis: 'unit', amount: 1500, from: month, reason: 'үнэ шинэчлэв' };
    expect((await call('PUT', '/admin/v1/prices/alerts', STAFF.support.sub, price)).statusCode).toBe(403);
    expect((await call('PUT', '/admin/v1/prices/nope', STAFF.finance.sub, price)).statusCode).toBe(404);
    expect((await call('PUT', '/admin/v1/prices/alerts', STAFF.finance.sub, { ...price, from: '2020-01' })).statusCode).toBe(400);
    expect((await call('PUT', '/admin/v1/prices/alerts', STAFF.finance.sub, price)).statusCode).toBe(204);
    const list = (await call('GET', '/admin/v1/prices', STAFF.support.sub)).json<{ items: object[] }>();
    expect(list.items).toContainEqual({ item: 'alerts', from: month, basis: 'unit', amount: 1500 });

    // Сангийн сар: харилцагчийн цагаар (Улаанбаатар).
    const now = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 7);
    const contract = { basis: 'tenant', amount: 50_000, from: now, reason: 'гэрээ #79' };
    expect((await call('PUT', `${base}/prices/alerts`, STAFF.finance.sub, contract)).statusCode).toBe(204);
    expect((await state('alerts'))?.price).toEqual({ basis: 'tenant', amount: 50_000, contract: true });

    const ask = (module: string) =>
      owner(async (c) =>
        (
          await c.query<{ id: string }>(
            `INSERT INTO module_requests (tenant_id, module, action, basis, amount) VALUES ($1, $2, 'enable', 'tenant', 50000) RETURNING id::text`,
            [id, module],
          )
        ).rows[0]?.id,
      );
    const pending = async () =>
      (await call('GET', `/admin/v1/module-requests?tenant_id=${id}`, STAFF.support.sub)).json<{ items: { id: string; module: string }[] }>().items;
    const first = await ask('alerts');
    expect(await pending()).toMatchObject([{ id: first, module: 'alerts', tenant_name: 'TN модуль', price: { basis: 'tenant', amount: 50_000 } }]);
    const decide = (rid: string | undefined, approve: boolean, who: string = STAFF.finance.sub) =>
      call('POST', `/admin/v1/module-requests/${String(rid)}/decision`, who, { approve, reason: 'шалгасан' });
    expect((await decide(first, true, STAFF.support.sub)).statusCode).toBe(403);
    expect((await decide(first, true)).statusCode).toBe(204);
    expect((await decide(first, true)).statusCode).toBe(409);
    expect(await state('alerts')).toMatchObject({ enabled: true });
    expect(await pending()).toEqual([]);

    await call('PUT', `${base}/prices/delivery`, STAFF.finance.sub, contract);
    expect((await decide(await ask('delivery'), false)).statusCode).toBe(204);
    expect(await state('delivery')).toMatchObject({ enabled: false });

    // Унтраахад сарын эцэс хүртэл ажиллана.
    const off = { enabled: false, reason: 'хүсэлтээр' };
    expect((await call('PUT', `${base}/modules/reports`, STAFF.support.sub, off)).statusCode).toBe(403);
    expect((await call('PUT', `${base}/modules/unit`, STAFF.finance.sub, off)).statusCode).toBe(404);
    expect((await call('PUT', `${base}/modules/reports`, STAFF.finance.sub, off)).statusCode).toBe(204);
    expect((await state('reports'))?.ends_on).toMatch(/-01$/);
  });
});

it('өгөгдөл татах холбоос: зөвхөн дэмжлэг, ерөнхий админ; эзэнгүй бол 400', async () => {
  const t = 'da000000-0000-7000-8000-0000000000e1';
  created.push(t);
  await owner(async (c) => {
    await c.query(`INSERT INTO tenants (id, name, unit_limit, status) VALUES ($1, 'Экспорт', 5, 'suspended')`, [t]);
    await c.query(`INSERT INTO roles (tenant_id, builtin, name) VALUES ($1, 'owner', 'Эзэн')`, [t]);
  });
  const url = `/admin/v1/tenants/${t}/data-exports`;
  for (const s of [STAFF.finance, STAFF.installer]) {
    expect((await call('GET', url, s.sub)).statusCode).toBe(403);
    expect((await call('POST', url, s.sub, { reason: 'туршилт' })).statusCode).toBe(403);
  }
  expect((await call('POST', url, STAFF.support.sub, {})).statusCode).toBe(400);
  const none = await call('POST', url, STAFF.support.sub, { reason: 'утсаар хүссэн' });
  expect(none.statusCode).toBe(400);
  await owner((c) =>
    c.query(`INSERT INTO users (tenant_id, idp_subject, email, display_name, role_id, unit_access)
             SELECT $1, 'int-tn-exp', 'exp-owner@tn.test', 'Эзэн', id, 'all' FROM roles WHERE tenant_id = $1`, [t]));
  const sent = await call('POST', url, STAFF.support.sub, { reason: 'утсаар хүссэн' });
  expect([sent.statusCode, sent.json()]).toEqual([202, { result: 'preparing' }]);
  const list = await call('GET', url, STAFF.super.sub);
  expect(list.json()).toMatchObject({ items: [{ by_staff: true, status: 'queued' }] });
  const history = await call('GET', `/admin/v1/tenants/${t}/history`, STAFF.support.sub);
  expect(history.json()).toMatchObject({ items: [{ action: 'data_export.send', reason: 'утсаар хүссэн' }] });
  expect((await call('POST', '/admin/v1/tenants/da000000-0000-7000-8000-0000000000ff/data-exports', STAFF.support.sub, { reason: 'утсаар хүссэн' })).statusCode).toBe(404);
  await owner((c) => c.query('DELETE FROM data_exports WHERE tenant_id = $1', [t]));
});

it('гэрээ дууссаны устгал: super_admin л батална, хугацаа болоогүй бол 409, баталсны дараа нээхгүй', async () => {
  const t = 'da000000-0000-7000-8000-0000000000e2';
  await owner((c) => c.query(`INSERT INTO tenants (id, name, unit_limit) VALUES ($1, 'Хаагдах ХХК', 5)`, [t]));
  const url = `/admin/v1/tenants/${t}/purge`;
  const body = { name: 'Хаагдах ХХК', reason: 'гэрээ дууссан' };
  const mine = async (sub: string) =>
    (await call('GET', '/admin/v1/tenants/closings', sub)).json<{ items: { tenant_id: string }[] }>().items.find((x) => x.tenant_id === t);
  expect((await call('GET', '/admin/v1/tenants/closings', STAFF.installer.sub)).statusCode).toBe(403);
  expect((await call('POST', url, STAFF.super.sub, body)).statusCode).toBe(404);

  await call('PATCH', `/admin/v1/tenants/${t}`, STAFF.super.sub, { status: 'suspended', reason: 'гэрээ дууссан' });
  expect(await mine(STAFF.support.sub)).toMatchObject({ state: 'waiting', ready: false, draft_invoices: 0, counts: { rows: {} }, mails: {} });
  const early = await call('POST', url, STAFF.super.sub, body);
  expect([early.statusCode, early.body.includes('устгах өдөр болоогүй'), early.body.includes('closing:')]).toEqual([409, true, false]);

  await owner((c) => c.query(`UPDATE platform.tenant_closings SET closed_at = now() - interval '31 days', purge_after = now() WHERE tenant_id = $1`, [t]));
  expect(await mine(STAFF.finance.sub)).toMatchObject({ ready: true });
  for (const s of [STAFF.support, STAFF.finance, STAFF.installer]) expect((await call('POST', url, s.sub, body)).statusCode).toBe(403);
  expect((await call('POST', url, STAFF.super.sub, { ...body, name: 'Өөр' })).statusCode).toBe(400);
  expect((await call('POST', url, STAFF.super.sub, { name: body.name })).statusCode).toBe(400);
  expect((await call('POST', url, STAFF.super.sub, body)).statusCode).toBe(202);
  expect((await call('POST', url, STAFF.super.sub, body)).statusCode).toBe(409);
  expect(await mine(STAFF.super.sub)).toMatchObject({ state: 'confirmed', ready: false });
  expect((await call('PATCH', `/admin/v1/tenants/${t}`, STAFF.super.sub, { status: 'active', reason: 'буцаах' })).statusCode).toBe(409);
  // Аль нэг тестийн `purge` процесс үүнийг авахгүйн тулд.
  await owner((c) => c.query('DELETE FROM tenants WHERE id = $1', [t]));
});

describe('/admin/v1/support-tickets', () => {
  it('жагсаалт, хариу, тэмдэглэл, хаалт; installer-т хаалттай', async () => {
    const t = 'da000000-0000-7000-8000-0000000000f1';
    const ticket = 'da000000-0000-4000-8000-0000000000f2';
    const url = '/admin/v1/support-tickets';
    await owner(async (c) => {
      await c.query(`INSERT INTO tenants (id, name, unit_limit) VALUES ($1, 'Хүсэлттэй ХХК', 1)`, [t]);
      await c.query(`INSERT INTO roles (tenant_id, builtin, name) VALUES ($1, 'owner', 'Эзэн')`, [t]);
      await c.query(`INSERT INTO users (id, tenant_id, email, display_name, role_id) SELECT $2, $1, 'st@tn.test', 'Дорж', id FROM roles WHERE tenant_id = $1`, [t, ticket]);
      await c.query(`INSERT INTO support_tickets (tenant_id, id, created_by, subject, category) VALUES ($1, $2, $2, 'Асуулт байна', 'question')`, [t, ticket]);
      await c.query(`INSERT INTO support_messages (tenant_id, ticket_id, id, user_id, body) VALUES ($1, $2, $2, $2, 'Яаж?')`, [t, ticket]);
    });
    try {
      const post = (sub: string, n: number, x: object = {}) =>
        call('POST', `${url}/${ticket}/messages`, sub, { id: `da000000-0000-4000-8000-00000000f${String(n)}`, body: 'Ингэнэ', internal: false, ...x });
      for (const r of [await call('GET', url, STAFF.installer.sub), await call('GET', `${url}/${ticket}`, STAFF.installer.sub), await post(STAFF.installer.sub, 100)])
        expect(r.statusCode).toBe(403);
      const list = await call('GET', `${url}?status=open&tenant_id=${t}`, STAFF.support.sub);
      expect(list.json()).toMatchObject({ items: [{ id: ticket, tenant_name: 'Хүсэлттэй ХХК', user_name: 'Дорж', user_email: 'st@tn.test', status: 'open' }] });
      expect((await call('GET', `${url}?status=x`, STAFF.support.sub)).statusCode).toBe(400);
      expect((await call('GET', `${url}/da000000-0000-4000-8000-0000000000ff`, STAFF.support.sub)).statusCode).toBe(404);
      expect((await call('GET', `${url}/x`, STAFF.support.sub)).statusCode).toBe(404);
      expect((await post(STAFF.support.sub, 101, { body: ' ' })).statusCode).toBe(400);
      expect((await post(STAFF.support.sub, 101, { internal: true })).json()).toMatchObject({ status: 'open', messages: [{ staff: false }, { staff: true, internal: true }] });
      expect((await post(STAFF.finance.sub, 102)).json()).toMatchObject({ status: 'answered', waiting_since: null });
      expect((await post(STAFF.support.sub, 102)).statusCode).toBe(409);
      expect((await call('POST', `${url}/${ticket}/close`, STAFF.support.sub)).json()).toMatchObject({ status: 'closed' });
      const actions = await owner(async (c) => c.query<{ action: string }>('SELECT action FROM platform.audit_log WHERE tenant_id = $1 ORDER BY id', [t]));
      expect(actions.rows.map((a) => a.action)).toEqual(['support_ticket.note', 'support_ticket.reply', 'support_ticket.close']);
    } finally {
      await owner(async (c) => {
        for (const table of ['support_tickets', 'audit_log', 'users', 'roles']) await c.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [t]).catch(() => undefined);
      });
    }
  });
});

describe('/admin/v1/announcements', () => {
  it('ноорог → нийтлэх → буцаах → устгах; буруу төлөв 409, буруу хугацаа 400, эрхгүйд 403', async () => {
    const id = 'da000000-0000-4000-8000-0000000000e1';
    const url = `/admin/v1/announcements/${id}`;
    const at = (h: number): string => new Date(Date.now() + h * 3_600_000).toISOString();
    const draft = { kind: 'maintenance', title: ' Сервер\nшинэчилнэ ', body: 'Түр тасална', work_from: at(2), until: at(4) };
    const as = STAFF.support.sub;
    try {
      for (const sub of [STAFF.installer.sub, STAFF.finance.sub]) {
        expect((await call('GET', '/admin/v1/announcements', sub)).statusCode).toBe(403);
        expect((await call('PUT', url, sub, draft)).statusCode).toBe(403);
      }
      for (const bad of [{ title: 'ab' }, { body: ' ' }, { until: null }, { work_from: null }, { kind: 'release' }, { until: at(1) }, { until: 'x' }, { extra: 1 }])
        expect((await call('PUT', url, as, { ...draft, ...bad })).statusCode).toBe(400);
      expect((await call('POST', `${url}/publish`, as, { at: null })).statusCode).toBe(404);
      expect((await call('PUT', url, as, draft)).json()).toMatchObject({ id, title: 'Сервер шинэчилнэ', state: 'draft', publish_at: null, readers: 0 });
      expect((await call('POST', `${url}/publish`, as, { at: at(5) })).statusCode).toBe(400);
      expect((await call('POST', `${url}/publish`, as, { at: at(1) })).json()).toMatchObject({ state: 'scheduled' });
      expect((await call('DELETE', url, as)).statusCode).toBe(409);
      expect((await call('POST', `${url}/publish`, as, { at: null })).json()).toMatchObject({ state: 'live' });
      expect((await call('POST', `${url}/publish`, as, { at: null })).statusCode).toBe(409);
      expect((await call('PUT', url, as, { ...draft, title: 'Зассан гарчиг' })).json()).toMatchObject({ state: 'live', title: 'Зассан гарчиг' });
      // Засвар эрт дууссан.
      await owner((c) => c.query(`UPDATE app.announcements SET publish_at = now() - interval '2 hours' WHERE id = $1`, [id]));
      expect((await call('PUT', url, as, { ...draft, work_from: at(-1), until: at(0) })).json()).toMatchObject({ state: 'ended' });
      expect((await call('POST', `${url}/withdraw`, as)).json()).toMatchObject({ state: 'draft' });
      expect((await call('DELETE', url, as)).statusCode).toBe(204);
      expect((await call('GET', '/admin/v1/announcements', as)).json()).not.toMatchObject({ items: [{ id }] });
      const actions = await owner(async (c) => c.query<{ action: string }>('SELECT action FROM platform.audit_log WHERE object_id = $1 ORDER BY id', [id]));
      expect(actions.rows.map((a) => a.action.replace('announcement.', ''))).toEqual(['create', 'publish', 'publish', 'update', 'update', 'withdraw', 'delete']);
    } finally {
      await owner((c) => c.query('DELETE FROM app.announcements WHERE id = $1', [id]));
    }
  });
});
