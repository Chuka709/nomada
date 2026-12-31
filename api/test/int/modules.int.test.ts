// Модуль ба үнэ (M09, ADR-0024): унтарсан модулийн зам бүр 403, үндсэн хэсэг нээлттэй; эзний хүсэлт, үнэ, тусгаарлалт.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { BillingOverview } from '../../src/billing/billing.controller';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp, type TestUser } from './helpers/app';
import { declaredRoutes } from './helpers/routes';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [other] = buildSeed() as [TenantSeed, ...TenantSeed[]];
const T = 'dc000000-0000-7000-8000-000000000001';
const OWNER_ROLE = 'dc000000-0000-7000-8000-000000000011';
const CLERK_ROLE = 'dc000000-0000-7000-8000-000000000012';
const boss: TestUser = { tenantId: T, idpSubject: 'mod-owner' };
/** Төлбөр хардаг, харин байгууллага удирддаггүй. */
const clerk: TestUser = { tenantId: T, idpSubject: 'mod-clerk' };
const NIL = '00000000-0000-4000-8000-000000000000';

/** Модульгүй controller: шинийг энд эсвэл `@NeedsModule`-д ЗААВАЛ шийдэж бүртгэнэ. */
const BASE = [
  'addresses/addresses', 'announcements/announcements', 'audit/audit', 'auth/me', 'billing/billing', 'billing/invoices', 'data-exports/data-export-links', 'data-exports/data-exports', 'devices/device-models', 'devices/devices', 'devices/devices-import',
  'driver-app/activation', 'drivers/driver-assignments', 'drivers/driver-fields', 'drivers/driver-photo', 'drivers/drivers',
  'health/health', 'health/service-status', 'history/coverage', 'history/messages', 'history/track', 'history/trips', 'install/activation', 'install/install', 'install/jobs', 'install/result',
  'install/work', 'onboarding/onboarding', 'places/place-fields', 'places/place-photos', 'places/places', 'raw/connections', 'raw/raw-packets', 'realtime/realtime',
  'sensors/sensors', 'share/shared-location',
  'state/network-gaps', 'state/presence', 'state/states', 'support-view/support-view', 'support/support', 'units/groups', 'units/maintenance', 'units/unit-archive', 'units/unit-copy', 'units/unit-documents', 'units/unit-fields', 'units/unit-photos', 'units/unit-tags', 'units/unit-templates', 'units/units',
  'users/login-events', 'users/me-mfa', 'users/me-sessions', 'users/mfa-policy',
  'users/roles', 'users/user-sessions', 'users/users',
];

let owner: Pool;
let app: TestApp;
const code = (r: { json(): unknown }) => (r.json() as { code?: string }).code;
const modulesOff = () => owner.query('DELETE FROM tenant_modules WHERE tenant_id = $1', [T]);
const turnOn = (m: string) => owner.query('INSERT INTO tenant_modules (tenant_id, module) VALUES ($1, $2) ON CONFLICT DO NOTHING', [T, m]);
const overview = async (u = boss): Promise<BillingOverview> => (await app.get('/v1/billing/modules', u)).json() as BillingOverview;
const itemOf = (o: BillingOverview, m: string) => o.items.find((i) => i.item === m);

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await owner.query('DELETE FROM tenants WHERE id = $1', [T]).catch(() => undefined);
  await owner.query(`INSERT INTO tenants (id, name, unit_limit) VALUES ($1, 'Модуль тест', 10)`, [T]);
  await owner.query(
    `INSERT INTO roles (id, tenant_id, builtin, name) VALUES ($2, $1, 'owner', 'Эзэн'), ($3, $1, NULL, 'Санхүү')`,
    [T, OWNER_ROLE, CLERK_ROLE],
  );
  await owner.query(
    `INSERT INTO role_permissions (tenant_id, role_id, permission)
     SELECT $1::uuid, $2::uuid, p FROM unnest($4::text[]) p UNION ALL SELECT $1::uuid, $3::uuid, 'billing.manage'`,
    [T, OWNER_ROLE, CLERK_ROLE, ['positions.view', 'reports.view', 'orders.manage', 'billing.manage', 'users.manage', 'chat.use']],
  );
  await owner.query(
    `INSERT INTO users (id, tenant_id, idp_subject, email, display_name, role_id, unit_access)
     VALUES (gen_random_uuid(), $1, 'mod-owner', 'owner@mod.test', 'Эзэн', $2, 'all'),
            (gen_random_uuid(), $1, 'mod-clerk', 'clerk@mod.test', 'Санхүү', $3, 'all')`,
    [T, OWNER_ROLE, CLERK_ROLE],
  );
  await owner.query(`INSERT INTO units (id, tenant_id, name) VALUES (gen_random_uuid(), $1, 'M-1'), (gen_random_uuid(), $1, 'M-2')`, [T]);
  app = await startApp({ WEBHOOK_SECRET_KEY: Buffer.alloc(32, 5).toString('base64') });
}, 300_000);

afterAll(async () => {
  await app.close();
  await owner.end();
});

describe('модулийн хаалт', () => {
  it('controller бүр модуль эсвэл үндсэн жагсаалтад', () => {
    const base = [...new Set(declaredRoutes().filter((r) => r.module === null).map((r) => r.file.replace('.controller.ts', '')))];
    expect(base.sort()).toEqual(BASE);
  });

  it('бүх модуль унтарсан: модулийн зам бүр 403 module_not_enabled, үндсэн хэсэг ажиллана', async () => {
    await modulesOff();
    const routes = declaredRoutes().filter((r) => r.module !== null && !r.driver);
    expect(routes.length).toBeGreaterThan(50);
    const leaks: string[] = [];
    for (const r of routes) {
      const url = r.path.replace(/:\w+/g, NIL);
      const res =
        r.method === 'GET' ? await app.get(url, boss)
        : r.method === 'DELETE' ? await app.delete(url, boss)
        : r.method === 'POST' ? await app.post(url, boss, {})
        : r.method === 'PUT' ? await app.put(url, boss, {})
        : await app.patch(url, boss, {});
      if (res.statusCode !== 403 || code(res) !== 'module_not_enabled') leaks.push(`${r.method} ${r.path} → ${String(res.statusCode)}`);
    }
    expect(leaks).toEqual([]);
    const me = await app.get('/v1/me', boss);
    // Үүргийн эрх хэвээр: модуль буцаж асахад юу ч дахин тохируулахгүй.
    expect(me.json()).toMatchObject({ modules: [], permissions: expect.arrayContaining(['orders.manage', 'reports.view']) as unknown });
    for (const url of ['/v1/units', '/v1/places', '/v1/groups', '/v1/billing/modules']) {
      expect((await app.get(url, boss)).statusCode, url).toBe(200);
    }
    for (const purpose of ['alerts', 'chat']) {
      expect(code(await app.post('/v1/realtime/token', boss, { purpose })), purpose).toBe('module_not_enabled');
    }
    expect((await app.post('/v1/realtime/token', boss, {})).statusCode).toBe(200);
  });

  it('асаалттай модуль л нээгдэнэ; цуцлагдсан нь хугацаа дуустал ажиллана; тайлан өөр модулийн хүснэгт авахгүй', async () => {
    await modulesOff();
    await turnOn('reports');
    expect((await app.get('/v1/reports/templates', boss)).statusCode).toBe(200);
    expect(code(await app.get('/v1/orders', boss))).toBe('module_not_enabled');
    const run = (tables: string[]) =>
      app.post('/v1/reports/runs', boss, { tables, from_date: '2026-12-01', to_date: '2026-12-01', scope: { all: true } });
    expect(code(await run(['geofence_visits']))).toBe('module_not_enabled');
    expect(code(await run(['routes']))).toBe('module_not_enabled');
    expect(code(await run(['summary']))).not.toBe('module_not_enabled');

    await owner.query(`UPDATE tenant_modules SET ends_on = (date_trunc('month', now()) + interval '2 months')::date WHERE tenant_id = $1`, [T]);
    expect((await app.get('/v1/reports/templates', boss)).statusCode).toBe(200);
    await owner.query(`UPDATE tenant_modules SET ends_on = (date_trunc('month', now()) - interval '1 month')::date WHERE tenant_id = $1`, [T]);
    expect(code(await app.get('/v1/reports/templates', boss))).toBe('module_not_enabled');
  });
});

describe('/v1/billing/modules', () => {
  it('үнэ, тоо, нийт дүн; асаах хүсэлт батлагдтал юу ч өөрчлөгдөхгүй', async () => {
    await modulesOff();
    await owner.query('DELETE FROM billing_module_months WHERE tenant_id = $1', [T]);
    const before = await overview();
    const unit = itemOf(before, 'unit');
    expect(before).toMatchObject({ currency: 'MNT', units: 2 });
    expect(unit).toMatchObject({ enabled: true, quantity: 2 });
    if (!unit?.price) throw new Error('seed үнэ алга');
    expect(before.total).toBe(unit.price.amount * 2);

    const price = itemOf(before, 'reports')?.price;
    if (!price) throw new Error('seed үнэ алга');
    const body = { module: 'reports', action: 'enable', price, note: 'тайлан хэрэгтэй' };
    // Харсан үнэ нь өөр бол илгээхгүй.
    expect((await app.post('/v1/billing/module-requests', boss, { ...body, price: { ...price, amount: price.amount - 1 } })).statusCode).toBe(409);
    const sent = await app.post('/v1/billing/module-requests', boss, body);
    expect(sent.statusCode).toBe(201);
    expect(itemOf(sent.json() as BillingOverview, 'reports')).toMatchObject({ enabled: false, quantity: 0, request: { action: 'enable' } });
    expect((sent.json() as BillingOverview).total).toBe(before.total);
    expect((await app.post('/v1/billing/module-requests', boss, body)).statusCode).toBe(409);
    expect(code(await app.get('/v1/reports/templates', boss))).toBe('module_not_enabled');
  });

  it('хүсэлтээ буцаана; өөр байгууллага хөндөж чадахгүй', async () => {
    const id = itemOf(await overview(), 'reports')?.request?.id;
    if (!id) throw new Error('хүсэлт алга');
    const stranger = other.users.find((u) => u.email.startsWith('owner@'));
    if (!stranger) throw new Error('owner');
    expect((await app.delete(`/v1/billing/module-requests/${id}`, stranger)).statusCode).toBe(404);
    expect((await app.delete('/v1/billing/module-requests/x', boss)).statusCode).toBe(404);
    const res = await app.delete(`/v1/billing/module-requests/${id}`, boss);
    expect(res.statusCode).toBe(200);
    expect(itemOf(res.json() as BillingOverview, 'reports')?.request).toBeNull();
    expect((await app.delete(`/v1/billing/module-requests/${id}`, boss)).statusCode).toBe(404);
  });

  it('цуцлах хүсэлтэд үнэ хэрэггүй; унтарсныг цуцлах, асаалттайг асаах → 409; буруу оролт → 400', async () => {
    await modulesOff();
    const post = (body: object) => app.post('/v1/billing/module-requests', boss, body);
    expect((await post({ module: 'alerts', action: 'cancel' })).statusCode).toBe(409);
    await turnOn('alerts');
    const price = itemOf(await overview(), 'alerts')?.price;
    expect((await post({ module: 'alerts', action: 'enable', price })).statusCode).toBe(409);
    expect((await post({ module: 'alerts', action: 'enable' })).statusCode).toBe(400);
    expect((await post({ module: 'unit', action: 'cancel' })).statusCode).toBe(400);
    expect((await post({ module: 'alerts', action: 'cancel' })).statusCode).toBe(201);
  });

  it('эрх: төлбөр хардаг хүн хүсэлт илгээхгүй; эрхгүй хүн үнэ харахгүй', async () => {
    expect((await app.get('/v1/billing/modules', clerk)).statusCode).toBe(200);
    expect((await app.post('/v1/billing/module-requests', clerk, { module: 'alerts', action: 'cancel' })).statusCode).toBe(403);
    await owner.query(`DELETE FROM role_permissions WHERE tenant_id = $1 AND role_id = $2`, [T, CLERK_ROLE]);
    expect((await app.get('/v1/billing/modules', clerk)).statusCode).toBe(403);
  });
});
