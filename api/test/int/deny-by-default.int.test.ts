// docs/05 (API5, deny by default): токенгүй хүсэлт бүр 401; ямар ч эрхгүй хэрэглэгчид зам бүр 403, зөвхөн доорх нь нээлттэй.
// Шинэ endpoint эрхээ шалгахгүй бол энд унана: OPEN-д нэмэхийн өмнө яагаад хэн ч ашиглаж болохыг тайлбарлана.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { startApp, type TestApp, type TestResponse, type TestUser } from './helpers/app';
import { type DeclaredRoute, declaredRoutes } from './helpers/routes';

const T = 'e7000000-0000-7000-8000-00000000de1a';
const nobody: TestUser = { tenantId: T, idpSubject: 'deny-nobody' };
const NIL = '00000000-0000-4000-8000-000000000000';

const OPEN = new Set([
  // Нэвтэрсэн хүний өөрийн мэдээлэл, тохиргоо, төхөөрөмж.
  'GET /v1/me', 'PUT /v1/me/preferences',
  'GET /v1/me/mfa', 'GET /v1/me/sessions', 'PUT /v1/me/sessions/current', 'PUT /v1/me/sessions/mail', 'DELETE /v1/me/sessions', 'DELETE /v1/me/sessions/:session_id',
  'GET /v1/me/notifications', 'PUT /v1/me/notifications', 'POST /v1/me/notifications/telegram-link', 'DELETE /v1/me/notifications/telegram-link',
  'POST /v1/me/notifications/push-devices', 'DELETE /v1/me/notifications/push-devices/:device_id', 'POST /v1/me/notifications/test',
  // Бүх хэрэглэгчид адил: зарлал, төхөөрөмжийн лавлах, эхлэх алхам (эрхээр нь шүүгдэнэ).
  'GET /v1/announcements', 'GET /v1/announcements/active', 'POST /v1/announcements/read',
  'GET /v1/device-models', 'GET /v1/device-models/:model_id', 'GET /v1/device-models/:model_id/setup',
  'GET /v1/onboarding',
  // Хүн бүр өөрийн хүсэлтээ бичнэ; бусдынх 404 (support-tickets.int.test.ts).
  'GET /v1/support/tickets', 'POST /v1/support/tickets', 'GET /v1/support/unread', 'GET /v1/support/tickets/:ticket_id',
  'POST /v1/support/tickets/:ticket_id/messages', 'POST /v1/support/tickets/:ticket_id/read', 'POST /v1/support/tickets/:ticket_id/close',
]);

let owner: Pool;
let app: TestApp;
const routes = declaredRoutes();
const name = (r: DeclaredRoute): string => `${r.method} ${r.path}`;
function call(r: DeclaredRoute, user?: TestUser): Promise<TestResponse> {
  const url = r.path.replace(/:\w+/g, NIL);
  switch (r.method) {
    case 'GET': return app.get(url, user);
    case 'DELETE': return app.delete(url, user);
    case 'POST': return app.post(url, user, {});
    case 'PATCH': return app.patch(url, user, {});
    case 'PUT': return app.put(url, user, {});
    default: throw new Error(r.method);
  }
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  // Шинэ байгууллагад бүх модуль асаалттай: 403 нь модулиас биш эрхээс болно.
  await owner.query(`INSERT INTO tenants (id, name, unit_limit) VALUES ($1, 'Эрхгүй тест', 10)`, [T]);
  await owner.query(`INSERT INTO roles (tenant_id, name) VALUES ($1, 'Эрхгүй')`, [T]);
  await owner.query(
    `INSERT INTO users (tenant_id, idp_subject, email, display_name, role_id, unit_access)
     SELECT $1, 'deny-nobody', 'nobody@deny.test', 'Х', id, 'all' FROM roles WHERE tenant_id = $1`,
    [T],
  );
  app = await startApp({ WEBHOOK_SECRET_KEY: Buffer.alloc(32, 5).toString('base64') });
}, 60_000);
afterAll(async () => {
  await app.close();
  for (const t of ['audit_log', 'users', 'roles']) await owner.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [T]).catch(() => undefined);
  await owner.end();
});

describe('анхдагчаар хаалттай', () => {
  it('токенгүй хүсэлт → 401 (@Public-аас бусад бүх зам)', async () => {
    const wrong: string[] = [];
    for (const r of routes.filter((x) => !x.open)) {
      const { statusCode } = await call(r);
      if (statusCode !== 401) wrong.push(`${name(r)} ${String(statusCode)}`);
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  it('ямар ч эрхгүй хэрэглэгч → 403, оролтыг нь ч шалгахгүй', async () => {
    const [wrong, needless]: [string[], string[]] = [[], []];
    for (const r of routes.filter((x) => !x.open)) {
      const res = await call(r, nobody);
      const code = res.statusCode === 403 ? (res.json() as { code?: string }).code : undefined;
      // Модуль унтраалттайгаас 403 гарвал эрхийн шалгалт батлагдахгүй.
      const denied = res.statusCode === 403 && code !== 'module_not_enabled';
      if (!denied && !OPEN.has(name(r))) wrong.push(`${name(r)} ${String(res.statusCode)} ${code ?? ''}`);
      if (denied && OPEN.has(name(r))) needless.push(name(r));
    }
    expect(wrong, 'эрхээ шалгахгүй зам').toEqual([]);
    expect(needless, 'OPEN-д илүү').toEqual([]);
  }, 60_000);

  it('OPEN-д устсан зам үлдээгүй', () => {
    const declared = new Set(routes.map(name));
    expect([...OPEN].filter((r) => !declared.has(r))).toEqual([]);
  });
});
