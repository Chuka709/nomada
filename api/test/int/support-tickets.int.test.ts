// Дэмжлэгийн хүсэлт (M09): хэн юуг харах, хариу → уншаагүй → и-мэйл, дотоод тэмдэглэл далд, гэрээ зогссон ч нээлттэй.
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createPool } from '../../src/db/pool';
import { loadNotifyEnv } from '../../src/notify/notify-env';
import { startNotifier } from '../../src/notify/notifier';
import type { TicketDetail, TicketView } from '../../src/support/support.controller';
import { startApp, type TestApp, type TestUser } from './helpers/app';
import { fakeSmtp } from './helpers/fake-smtp';

const T = 'e5000000-0000-7000-8000-0000000000a1';
const O = 'e5000000-0000-7000-8000-0000000000b1';
const STAFF = 'e5000000-0000-7000-8000-0000000000c1';
const boss: TestUser = { tenantId: T, idpSubject: 'sup-owner' };
const viewer: TestUser = { tenantId: T, idpSubject: 'sup-viewer' };
const stranger: TestUser = { tenantId: O, idpSubject: 'sup-other' };
const URL = '/v1/support/tickets';
const id = (n: number): string => `e5000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const fresh = (n: number, x: object = {}) => ({ id: id(n), subject: 'Машин  газрын\nзураг дээр алга', category: 'problem', body: 'Өглөөнөөс хойш', ...x });

let api: TestApp;
let owner: Pool;
const list = async (u: TestUser): Promise<TicketView[]> => ((await api.get(URL, u)).json() as { data: TicketView[] }).data;
const unread = async (u: TestUser): Promise<number> => ((await api.get('/v1/support/unread', u)).json() as { count: number }).count;
const reply = (ticket: number, message: number, body: string, internal = false) =>
  owner.query('SELECT platform.reply_support_ticket($1, $2, $3, $4, $5)', [STAFF, id(ticket), id(message), body, internal]);

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  for (const t of [T, O]) {
    await owner.query('INSERT INTO tenants (id, name, unit_limit) VALUES ($1, $2, 10)', [t, t === T ? 'Хүсэлт ХХК' : 'Өөр']);
    await owner.query(`INSERT INTO roles (tenant_id, builtin, name) VALUES ($1, 'owner', 'Эзэн'), ($1, NULL, 'Харагч')`, [t]);
  }
  await owner.query(`INSERT INTO role_permissions (tenant_id, role_id, permission) SELECT tenant_id, id, 'users.manage' FROM roles WHERE builtin = 'owner' AND tenant_id = ANY($1)`, [[T, O]]);
  await owner.query(
    `INSERT INTO users (tenant_id, idp_subject, email, display_name, role_id, unit_access)
     SELECT r.tenant_id, v.sub, v.sub || '@sup.test', v.sub, r.id, 'all' FROM roles r
       JOIN (VALUES ($1::uuid, 'Эзэн', 'sup-owner'), ($1, 'Харагч', 'sup-viewer'), ($2::uuid, 'Эзэн', 'sup-other')) v (t, role, sub) ON v.t = r.tenant_id AND v.role = r.name`,
    [T, O],
  );
  await owner.query(`INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES ($1, 'sup-staff', 's@sup.test', 'Болд', 'support')`, [STAFF]);
  api = await startApp();
}, 60_000);
afterAll(async () => {
  await api.close();
  for (const table of ['support_tickets', 'audit_log', 'users', 'roles'])
    await owner.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, [[T, O]]).catch(() => undefined);
  await owner.end();
});

describe('дэмжлэгийн хүсэлт', () => {
  it('нээх: гарчиг нэг мөр болно, дахин илгээвэл давхардахгүй, буруу оролт 400', async () => {
    const r = await api.post(URL, viewer, fresh(1));
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      id: id(1), subject: 'Машин газрын зураг дээр алга', status: 'open', mine: true, unread: false, author: 'sup-viewer',
      messages: [{ staff: false, author: 'sup-viewer', body: 'Өглөөнөөс хойш' }],
    });
    expect((await api.post(URL, viewer, fresh(1))).statusCode).toBe(200);
    expect(await list(viewer)).toHaveLength(1);
    expect((await api.post(URL, boss, fresh(1))).statusCode).toBe(409);
    expect((await api.post(URL, stranger, fresh(1))).statusCode).toBe(409);
    for (const bad of [{ subject: ' a ' }, { category: 'x' }, { body: '  ' }, { body: 'x'.repeat(5001) }, { extra: 1 }])
      expect((await api.post(URL, viewer, fresh(9, bad))).statusCode).toBe(400);
    expect((await api.get(`${URL}?after=xx`, viewer)).statusCode).toBe(400);
  });

  it('хүн өөрийнхөө, хэрэглэгч удирддаг хүн бүгдийг; өөр байгууллага юу ч үгүй', async () => {
    await api.post(URL, boss, fresh(2, { urgent: true }));
    expect((await list(viewer)).map((t) => t.id)).toEqual([id(1)]);
    expect((await list(boss)).map((t) => [t.id, t.mine])).toEqual([[id(2), true], [id(1), false]]);
    expect(await list(stranger)).toEqual([]);
    for (const [u, n] of [[viewer, 2], [stranger, 1]] as const) {
      const one = `${URL}/${id(n)}`;
      expect((await api.get(one, u)).statusCode).toBe(404);
      expect((await api.post(`${one}/messages`, u, { id: id(50), body: 'x' })).statusCode).toBe(404);
      expect((await api.post(`${one}/read`, u)).statusCode).toBe(404);
      expect((await api.post(`${one}/close`, u)).statusCode).toBe(404);
    }
    expect((await api.get(URL)).statusCode).toBe(401);
  });

  it('хуудаслалт', async () => {
    const first = (await api.get(`${URL}?limit=1`, boss)).json() as { data: TicketView[]; next_cursor: string };
    const next = (await api.get(`${URL}?limit=1&after=${first.next_cursor}`, boss)).json() as { data: TicketView[]; next_cursor: string | null };
    expect([...first.data, ...next.data].map((t) => t.id)).toEqual([id(2), id(1)]);
    expect(next.next_cursor).toBeNull();
  });

  it('ажилтны хариу харагдана, дотоод тэмдэглэл үгүй; уншсаныг зөвхөн бичсэн хүн тэмдэглэнэ', async () => {
    await reply(1, 101, 'Дотоод: төхөөрөмж нь унтарсан', true);
    expect(await unread(viewer)).toBe(0);
    await reply(1, 102, 'Төхөөрөмжийн тэжээлийг шалгана уу');
    expect([await unread(viewer), await unread(boss)]).toEqual([1, 0]);
    const t = (await api.get(`${URL}/${id(1)}`, viewer)).json() as TicketDetail;
    expect(t).toMatchObject({ status: 'answered', unread: true });
    expect(t.messages.map((m) => [m.staff, m.author, m.body])).toEqual([
      [false, 'sup-viewer', 'Өглөөнөөс хойш'], [true, 'Болд', 'Төхөөрөмжийн тэжээлийг шалгана уу'],
    ]);
    expect(JSON.stringify(t)).not.toContain('internal');
    await api.post(`${URL}/${id(1)}/read`, boss);
    expect(await unread(viewer)).toBe(1);
    expect((await api.post(`${URL}/${id(1)}/messages`, viewer, { id: id(101), body: 'x' })).statusCode).toBe(409);
  });

  it('и-мэйл: манай хайрцагт, бичсэн хүнд; мессежийн агуулга орохгүй', async () => {
    const mails: string[] = [];
    const smtp = fakeSmtp(mails);
    await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));
    const notifier = await startNotifier(
      loadNotifyEnv({
        NOTIFY_DATABASE_URL: inject('notifyUrl'),
        WEB_URL: 'http://web.test',
        NOTIFY_PORT: '0',
        NOTIFY_POLL_MS: '50',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: String((smtp.address() as AddressInfo).port),
        SUPPORT_EMAIL: 'help@nomada.test',
        ADMIN_WEB_URL: 'http://admin.test/',
      }),
      () => undefined,
    );
    try {
      await vi.waitFor(() => {
        // Quoted-printable-ийн урт мөрийн таслалт.
        mails.forEach((m, i) => (mails[i] = m.replace(/=\n/g, '')));
        expect(mails.filter((m) => m.includes(`/support/${id(1)}`) || m.includes(`/support/${id(2)}`))).toHaveLength(3);
      }, { timeout: 10_000, interval: 50 });
      const reply1 = mails.filter((m) => /^To: .*sup-viewer@sup\.test/m.test(m));
      expect(reply1).toHaveLength(1);
      expect(reply1[0]).toContain(`http://web.test/support/${id(1)}`);
      expect(mails.filter((m) => /^To: .*help@nomada\.test/m.test(m) && m.includes(`http://admin.test/support/${id(2)}`))).toHaveLength(1);
      const { rows } = await owner.query<{ state: string }>('SELECT state FROM support_mails WHERE tenant_id = $1', [T]);
      expect(rows.map((r) => r.state)).toEqual(['sent', 'sent', 'sent']);
    } finally {
      await notifier.close();
      smtp.close();
    }
  });

  it('уншаад нэмж бичвэл манай ээлж болно; хаасныг дахин нээнэ', async () => {
    expect((await api.post(`${URL}/${id(1)}/read`, viewer)).statusCode).toBe(204);
    expect(await unread(viewer)).toBe(0);
    const again = await api.post(`${URL}/${id(1)}/messages`, viewer, { id: id(103), body: 'Тэжээлтэй байна' });
    expect(again.json()).toMatchObject({ status: 'open' });
    expect((await api.post(`${URL}/${id(1)}/close`, viewer)).json()).toMatchObject({ status: 'closed' });
    expect((await api.post(`${URL}/${id(1)}/messages`, boss, { id: id(104), body: 'Дахин алга болсон' })).json()).toMatchObject({ status: 'open' });
  });

  it('гэрээ зогссон байгууллага ч бичнэ', async () => {
    await owner.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [O]);
    expect((await api.get('/v1/units', stranger)).statusCode).toBe(403);
    expect((await api.post(URL, stranger, fresh(3))).statusCode).toBe(200);
    expect(await list(stranger)).toHaveLength(1);
  });

  it('өдөрт 10 хүсэлт', async () => {
    for (let n = 20; n < 29; n += 1) expect((await api.post(URL, viewer, fresh(n))).statusCode).toBe(200);
    expect((await api.post(URL, viewer, fresh(29))).statusCode).toBe(429);
  });
});
