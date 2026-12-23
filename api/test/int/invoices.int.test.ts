// Нэхэмжлэл (M09, ADR-0024 §4–5): ноорог → шалгах → гаргах → и-мэйл → харилцагч татах → төлбөр, залруулга; эрх, тусгаарлалт.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AdminAppModule } from '../../src/admin/admin-app.module';
import { ADMIN_ENV, loadAdminEnv } from '../../src/admin/admin-env';
import type { AdminInvoiceDetail, AdminInvoiceList } from '../../src/admin/invoices.controller';
import type { InvoiceDetail, InvoiceList } from '../../src/billing/invoices.controller';
import { createPool } from '../../src/db/pool';
import { ReportsDb } from '../../src/db/reports-db';
import { loadNotifyEnv } from '../../src/notify/notify-env';
import { startNotifier } from '../../src/notify/notifier';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp, type TestUser } from './helpers/app';
import { fakeSmtp } from './helpers/fake-smtp';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [other] = buildSeed() as [TenantSeed, ...TenantSeed[]];
const ISS = 'http://localhost:8180/realms/nomada-staff';
const T = 'dd000000-0000-7000-8000-000000000001';
const ROLE = 'dd000000-0000-7000-8000-000000000011';
const VIEW_ROLE = 'dd000000-0000-7000-8000-000000000012';
const boss: TestUser = { tenantId: T, idpSubject: 'inv-owner' };
const viewer: TestUser = { tenantId: T, idpSubject: 'inv-viewer' };
const FINANCE = 'dd000000-0000-7000-8000-000000000021';
const NIL = '00000000-0000-4000-8000-000000000000';
const seller = {
  name: 'Номада Тест ХХК', register_no: '1234567', address: null, phone: null, email: 'finance@nomada.test',
  bank_name: 'Тест банк', bank_account: '5000000000', vat_payer: true,
};

let owner: Pool;
let app: TestApp;
let admin: NestFastifyApplication;
let jwks: Server;
let pair: Awaited<ReturnType<typeof generateKeyPair>>;
let reports: ReportsDb;
const mails: string[] = [];
const code = (r: { json(): unknown }) => (r.json() as { code?: string }).code;

async function staff(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, sub = 'int-inv-finance') {
  const token = await new SignJWT({ typ: 'Bearer' })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setSubject(sub).setIssuer(ISS).setAudience('gps-admin-api').setIssuedAt()
    .setExpirationTime('5m').sign(pair.privateKey);
  return admin.getHttpAdapter().getInstance().inject({
    method, url: `/admin/v1/${url}`, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}),
  });
}
const detail = async (id: string) => (await staff('GET', `invoices/${id}`)).json<AdminInvoiceDetail>();
const listOf = async (state: string) => (await staff('GET', `invoices?state=${state}&tenant_id=${T}`)).json<AdminInvoiceList>().items;
/** Гарсан нэхэмжлэл устдаггүй (trigger): тестийн мөрийг зөвхөн эзэн, trigger-гүй цэвэрлэнэ. */
async function wipe(): Promise<void> {
  const c = await owner.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL session_replication_role = replica');
    for (const t of ['invoice_mails', 'invoice_payments', 'invoice_charges', 'invoice_lines', 'invoices']) await c.query(`DELETE FROM ${t}`);
    await c.query('DELETE FROM app.billing_seller');
    await c.query('COMMIT');
  } finally {
    c.release();
  }
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await wipe();
  await owner.query(`INSERT INTO tenants (id, name, unit_limit) VALUES ($1, 'Нэхэмжлэл тест', 10)`, [T]);
  await owner.query(`INSERT INTO roles (id, tenant_id, builtin, name) VALUES ($2, $1, 'owner', 'Эзэн'), ($3, $1, NULL, 'Хянагч')`, [T, ROLE, VIEW_ROLE]);
  await owner.query(
    `INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES ($1, $2, 'positions.view'), ($1, $2, 'billing.manage'), ($1, $3, 'positions.view')`,
    [T, ROLE, VIEW_ROLE],
  );
  await owner.query(
    `INSERT INTO users (id, tenant_id, idp_subject, email, display_name, role_id, unit_access)
     VALUES (gen_random_uuid(), $1, 'inv-owner', 'owner@inv.test', 'Эзэн', $2, 'all'),
            (gen_random_uuid(), $1, 'inv-viewer', 'viewer@inv.test', 'Хянагч', $3, 'all')`,
    [T, ROLE, VIEW_ROLE],
  );
  await owner.query(`INSERT INTO units (id, tenant_id, name, plate_number) VALUES (gen_random_uuid(), $1, 'I-1', '0001 УБА'), (gen_random_uuid(), $1, 'I-2', NULL)`, [T]);

  // Шинэ байгууллагад бүх модуль асаалттай: дүнг тогтвортой байлгахын тулд зөвхөн машин.
  for (const t of ['tenant_modules', 'billing_module_months']) await owner.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [T]);

  pair = await generateKeyPair('RS256');
  const body = JSON.stringify({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
  jwks = createServer((_, res) => res.setHeader('content-type', 'application/json').end(body));
  await new Promise<void>((r) => jwks.listen(0, '127.0.0.1', r));
  await owner.query(`DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gps_admin_api') THEN
      CREATE ROLE gps_admin_api LOGIN PASSWORD 'int_test_admin_pw' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; END IF; END $$`);
  await owner.query('GRANT gps_platform TO gps_admin_api WITH INHERIT TRUE, SET FALSE');
  await owner.query(
    `INSERT INTO platform.staff (id, idp_subject, email, display_name, role)
     VALUES ($1, 'int-inv-finance', 'finance@inv.test', 'Санхүү', 'finance'), (gen_random_uuid(), 'int-inv-support', 'support@inv.test', 'Дэмжлэг', 'support')`,
    [FINANCE],
  );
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
  reports = new ReportsDb({ connectionString: inject('reportsUrl'), role: 'gps_reports', connectTimeoutMs: 5_000, statementTimeoutMs: 10_000 }, () => undefined);
}, 300_000);

afterAll(async () => {
  await wipe();
  await owner.query('DELETE FROM tenants WHERE id = $1', [T]).catch(() => undefined);
  await reports.close();
  await admin.close();
  await app.close();
  await owner.end();
  jwks.closeAllConnections();
  await new Promise((r) => jwks.close(r));
});

describe('нэхэмжлэлийн урсгал', () => {
  let id = '';
  let total = 0;
  let number = '';

  it('ноорог өөрөө үүснэ, дахин ажиллахад давхардахгүй; харилцагчид харагдахгүй', async () => {
    const r = await reports.openInvoices();
    expect(r.changed).toBeGreaterThan(0);
    expect(r.failed).toBe(0);
    await reports.openInvoices();
    const drafts = await listOf('draft');
    expect(drafts).toHaveLength(1);
    id = drafts[0]?.id ?? '';
    const d = await detail(id);
    expect(d).toMatchObject({ kind: 'monthly', status: 'draft', number: null, seller: null, buyer: { name: 'Нэхэмжлэл тест' }, unpriced: [] });
    expect(d.lines).toMatchObject([{ description: 'Машин', quantity: 2, price: 20_000, amount: 40_000 }]);
    expect((await app.get('/v1/billing/invoices', boss)).json()).toMatchObject({ outstanding: 0, items: [], next_cursor: null });
    expect((await app.get(`/v1/billing/invoices/${id}`, boss)).statusCode).toBe(404);
    expect((await app.get(`/v1/billing/invoices/${id}/file`, boss)).statusCode).toBe(404);
  });

  it('гар мөр нэмнэ; нэхэмжлэгчгүй, харснаас өөр дүнтэй бол гаргахгүй', async () => {
    const reason = 'гэрээ 12';
    expect((await staff('PUT', `invoices/${id}/lines`, { lines: [{ description: 'GPS төхөөрөмж', quantity: 1, price: 150_000 }], reason })).statusCode).toBe(204);
    expect((await staff('POST', `invoices/${id}/issue`, { total: 190_000, reason })).statusCode).toBe(409);
    expect((await staff('PUT', 'billing/seller', { ...seller, reason })).statusCode).toBe(204);
    expect((await staff('GET', 'billing/seller')).json()).toEqual({ seller });
    const details = { legal_name: 'Нэхэмжлэл Тест ХХК', register_no: '7654321', address: null };
    expect((await staff('PUT', `tenants/${T}/billing-details`, { ...details, reason })).statusCode).toBe(204);
    expect((await staff('GET', `tenants/${T}/billing-details`)).json()).toEqual({ details });
    await staff('POST', `invoices/${id}/refresh`);
    const d = await detail(id);
    total = d.total;
    expect(d).toMatchObject({ subtotal: 190_000, vat: 19_000, total: 209_000, buyer: { name: 'Нэхэмжлэл Тест ХХК' } });
    expect((await staff('POST', `invoices/${id}/issue`, { total: total - 1, reason })).statusCode).toBe(409);
    const draft = await staff('GET', `invoices/${id}/file?format=pdf`);
    expect(draft.headers['content-disposition']).toContain(encodeURIComponent('Ноорог.pdf'));
  });

  it('гаргана: дугаар, хугацаа; дахин гаргахгүй; и-мэйл PDF, XLSX хавсралттай зөвхөн төлбөр хардаг хүнд', async () => {
    const res = await staff('POST', `invoices/${id}/issue`, { total, reason: 'шалгасан' });
    expect(res.statusCode).toBe(200);
    number = res.json<{ number: string }>().number;
    expect(number).toMatch(/^N\d{4}-\d{5}$/);
    expect((await staff('POST', `invoices/${id}/issue`, { total, reason: 'шалгасан' })).statusCode).toBe(409);
    expect((await staff('PUT', `invoices/${id}/lines`, { lines: [], reason: 'өөрчлөх' })).statusCode).toBe(409);

    const smtp = fakeSmtp(mails);
    await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));
    const notifier = await startNotifier(
      loadNotifyEnv({
        NOTIFY_DATABASE_URL: inject('notifyUrl'), NOTIFY_PORT: '0', NOTIFY_POLL_MS: '50', NOTIFY_SEND_TIMEOUT_MS: '2000',
        WEB_URL: 'http://localhost:3000', SMTP_HOST: '127.0.0.1', SMTP_PORT: String((smtp.address() as AddressInfo).port),
      }),
      () => undefined,
    );
    await expect.poll(async () => (await detail(id)).mails, { timeout: 15_000 }).toMatchObject([{ kind: 'issued', state: 'sent', email: 'owner@inv.test' }]);
    await notifier.close();
    await new Promise((r) => smtp.close(r));
    const mine = mails.filter((m) => m.includes('owner@inv.test'));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toContain(`filename=${number}.pdf`);
    expect(mine[0]).toContain(`filename=${number}.xlsx`);
    expect(mails.join()).not.toContain('viewer@inv.test');
  });

  it('харилцагч: жагсаалт, дэлгэрэнгүй, файл; төлбөр хоцорч блоклогдсон ч нээлттэй, гэрээ дууссан бол хаалттай', async () => {
    const list = (await app.get('/v1/billing/invoices', boss)).json() as InvoiceList;
    expect(list).toMatchObject({ outstanding: total, overdue: 0, items: [{ id, number, total, outstanding: total, state: 'open' }] });
    await owner.query(`UPDATE tenants SET status = 'soft_blocked' WHERE id = $1`, [T]);
    const one = (await app.get(`/v1/billing/invoices/${id}`, boss)).json() as InvoiceDetail;
    expect(one).toMatchObject({ number, doc: { seller: { bank_account: '5000000000' }, vat_rate: 10 }, corrections: [], payments: [] });
    // Манай дотоод мэдээлэл гарахгүй.
    expect(JSON.stringify(one)).not.toMatch(/staff|reference|tenant_id|шалгасан/);
    const pdf = await app.get(`/v1/billing/invoices/${id}/file`, boss);
    expect([pdf.statusCode, pdf.headers['content-type'], pdf.rawPayload.subarray(0, 5).toString()]).toEqual([200, 'application/pdf', '%PDF-']);
    expect(pdf.headers['content-disposition']).toContain(`filename="${number}.pdf"`);
    expect((await app.get(`/v1/billing/invoices/${id}/file?format=xlsx`, boss)).rawPayload.subarray(0, 2).toString()).toBe('PK');
    expect((await app.get(`/v1/billing/invoices/${id}/file?format=exe`, boss)).statusCode).toBe(400);
    expect(code(await app.get('/v1/units', boss))).toBe('tenant_soft_blocked');
    await owner.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [T]);
    expect(code(await app.get('/v1/billing/invoices', boss))).toBe('tenant_suspended');
    await owner.query(`UPDATE tenants SET status = 'active' WHERE id = $1`, [T]);
  });

  it('тусгаарлалт, эрх: өөр байгууллага 404, эрхгүй хэрэглэгч 403', async () => {
    const stranger = other.users.find((x) => x.email.startsWith('owner@'));
    if (!stranger) throw new Error('owner');
    for (const url of [`/v1/billing/invoices/${id}`, `/v1/billing/invoices/${id}/file`]) {
      expect((await app.get(url, stranger)).statusCode, url).toBe(404);
      expect((await app.get(url, viewer)).statusCode, url).toBe(403);
    }
    expect((await app.get('/v1/billing/invoices', viewer)).statusCode).toBe(403);
    expect((await app.get(`/v1/billing/invoices?cursor=${id}`, stranger)).json()).toMatchObject({ items: [] });
    for (const x of ['x', NIL]) expect((await app.get(`/v1/billing/invoices/${x}`, boss)).statusCode).toBe(404);
    // Дэмжлэг төлбөр өөрчлөхгүй.
    const pay = { paid_on: '2026-12-01', amount: 1, method: 'bank', reference: null, reason: 'тест' };
    for (const [m, url, b] of [
      ['POST', `invoices/${id}/payments`, pay], ['POST', `invoices/${id}/issue`, { total, reason: 'тест' }],
      ['PUT', 'billing/seller', { ...seller, reason: 'тест' }], ['POST', `tenants/${T}/invoices`, { reason: 'тест' }],
    ] as const) {
      expect((await staff(m, url, b, 'int-inv-support')).statusCode, url).toBe(403);
    }
  });

  it('төлбөр: үлдэгдлээс их бол 409, хэсэгчлэн, хүчингүй болгох, бүтэн', async () => {
    const [today] = (await owner.query<{ d: string }>('SELECT app.invoice_today()::text AS d')).rows;
    const pay = (amount: number) =>
      staff('POST', `invoices/${id}/payments`, { paid_on: today?.d, amount, method: 'bank', reference: 'гүйлгээ 1', reason: 'хуулга' });
    expect((await pay(total + 1)).statusCode).toBe(409);
    const first = await pay(9_000);
    expect(first.statusCode).toBe(201);
    expect((await detail(id)).balance).toEqual({ corrections: 0, paid: 9_000, outstanding: total - 9_000 });
    expect((await staff('POST', `invoice-payments/${first.json<{ id: string }>().id}/void`, { reason: 'буруу бүртгэсэн' })).statusCode).toBe(204);
    expect((await detail(id)).payments).toMatchObject([{ amount: 9_000, staff_name: 'Санхүү', voided: true }]);
    expect((await pay(100_000)).statusCode).toBe(201);
    const one = (await app.get(`/v1/billing/invoices/${id}`, boss)).json() as InvoiceDetail;
    expect(one).toMatchObject({ outstanding: total - 100_000, state: 'open', payments: [{ amount: 100_000, method: 'bank' }] });
  });

  it('залруулга үлдэгдлийг бууруулна; үлдсэнийг төлөхөд «төлсөн»', async () => {
    const res = await staff('POST', `tenants/${T}/invoices`, { corrects: id, reason: 'төхөөрөмж буцаасан' });
    expect(res.statusCode).toBe(201);
    const fix = res.json<{ id: string }>().id;
    await staff('PUT', `invoices/${fix}/lines`, { lines: [{ description: 'Буцаалт: GPS төхөөрөмж', quantity: -1, price: 50_000 }], reason: 'буцаалт' });
    expect((await staff('POST', `invoices/${fix}/issue`, { total: -55_000, reason: 'буцаалт' })).statusCode).toBe(200);
    const left = total - 100_000 - 55_000;
    const list = (await app.get('/v1/billing/invoices', boss)).json() as InvoiceList;
    expect(list.outstanding).toBe(left);
    expect(list.items.map((i) => [i.state, i.total, i.outstanding])).toEqual([['correction', -55_000, 0], ['open', total, left]]);
    const [today] = (await owner.query<{ d: string }>('SELECT app.invoice_today()::text AS d')).rows;
    await staff('POST', `invoices/${id}/payments`, { paid_on: today?.d, amount: left, method: 'cash', reference: null, reason: 'бэлэн' });
    expect((await listOf('paid')).map((i) => i.id)).toEqual([id]);
    expect((await staff('GET', 'invoices')).json<AdminInvoiceList>().summary).toMatchObject({ open: 0, overdue: 0 });
  });

  it('хуудаслалт таслахгүй, давхардуулахгүй; буруу оролт 400, байхгүй 404', async () => {
    for (let i = 0; i < 52; i++) await staff('POST', `tenants/${T}/invoices`, { reason: 'олон ноорог' });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: AdminInvoiceList = (await staff('GET', `invoices?tenant_id=${T}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)).json();
      seen.push(...page.items.map((i) => i.id));
      cursor = page.next_cursor;
    } while (cursor);
    expect([seen.length, new Set(seen).size]).toEqual([54, 54]);
    expect((await staff('GET', 'invoices?state=x')).statusCode).toBe(400);
    expect((await staff('GET', `invoices/${NIL}`)).statusCode).toBe(404);
    expect((await staff('POST', `invoices/${id}/payments`, { paid_on: '2026-13-01', amount: 1.5, method: 'x', reference: null, reason: 'тест' })).statusCode).toBe(400);
  });
});
