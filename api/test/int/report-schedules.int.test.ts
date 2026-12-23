// Хуваарьт тайлан (M03, ADR-0020 §5): API → `reports` процесс захиалж гаргана → `notify` процесс и-мэйлээр холбоос илгээнэ.
import type { AddressInfo, Server as TcpServer } from 'node:net';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createPool } from '../../src/db/pool';
import { type Notifier, startNotifier } from '../../src/notify/notifier';
import { loadNotifyEnv } from '../../src/notify/notify-env';
import type { ScheduleView } from '../../src/reports/report-schedules.controller';
import { type Reporter, startReporter } from '../../src/reports/reporter';
import { loadReportsEnv } from '../../src/reports/reports-env';
import type { RunView } from '../../src/reports/reports.controller';
import { buildSeed, type SeedUser, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';
import { fakeSmtp } from './helpers/fake-smtp';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
const user = (login: string): SeedUser => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user('owner');
const limited = user('viewer');
const URL = '/v1/reports/schedules';
const mails: string[] = [];
let api: TestApp;
let owner: Pool;
let smtp: TcpServer;
let reporter: Reporter;
let notifier: Notifier;
let template: string;

const body = (x: object = {}) => ({ template_id: template, frequency: 'daily', hour: 8, recipient_ids: [boss.id], ...x });
const make = async (who: SeedUser, x: object = {}): Promise<ScheduleView> => {
  const r = await api.post(URL, who, body(x));
  expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
  return r.json() as ScheduleView;
};
const list = async (who: SeedUser): Promise<ScheduleView[]> => ((await api.get(URL, who)).json() as { data: ScheduleView[] }).data;
const runs = async (who: SeedUser): Promise<RunView[]> => ((await api.get('/v1/reports/runs', who)).json() as { data: RunView[] }).data;
const due = (): Promise<unknown> => owner.query('UPDATE report_schedules SET next_run_at = now()');
const soon = (check: () => void | Promise<void>): Promise<void> => vi.waitFor(check, { timeout: 20_000, interval: 50 });
/** Гарчиг (RFC 2047), биеийг (QP, base64) задална. */
const textOf = (mail: string): string => {
  const qp = (s: string): Buffer =>
    Buffer.from(s.replace(/=\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1');
  return [
    qp(mail).toString('utf8'),
    ...[...mail.matchAll(/^[A-Za-z0-9+/=\n]{60,}$/gm)].map((m) => Buffer.from(m[0], 'base64').toString('utf8')),
  ].join('\n');
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
  smtp = fakeSmtp(mails);
  await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));
  reporter = await startReporter(
    loadReportsEnv({
      REPORTS_DATABASE_URL: inject('reportsUrl'), CLICKHOUSE_URL: inject('clickhouseUrl'),
      REPORTS_CLICKHOUSE_PASSWORD: 'gps_reports_ch_local', S3_ENDPOINT: inject('s3Url'), S3_CREATE_BUCKET: 'true',
      REPORTS_PORT: '0', REPORTS_POLL_MS: '50', REPORTS_SCHEDULE_POLL_MS: '50',
    }),
    () => undefined,
  );
  notifier = await startNotifier(
    loadNotifyEnv({
      NOTIFY_DATABASE_URL: inject('notifyUrl'), NOTIFY_PORT: '0', NOTIFY_POLL_MS: '50', NOTIFY_SEND_TIMEOUT_MS: '2000',
      WEB_URL: 'http://localhost:3000', SMTP_HOST: '127.0.0.1', SMTP_PORT: String((smtp.address() as AddressInfo).port),
    }),
    () => undefined,
  );
}, 300_000);
const clean = async (): Promise<void> => {
  await owner.query('DELETE FROM report_schedules');
  await owner.query('DELETE FROM report_runs');
  await owner.query('DELETE FROM report_templates');
};
beforeEach(async () => {
  await clean();
  mails.length = 0;
  const r = await api.post('/v1/reports/templates', boss, {
    name: 'Өглөөний гүйлт', period: 'month', tables: ['summary', 'last_data'], scope: { all: true },
  });
  template = (r.json() as { id: string }).id;
});
afterAll(async () => {
  await notifier.close();
  await reporter.close();
  await api.close();
  await clean();
  await new Promise((r) => smtp.close(r));
  await owner.end();
});

describe('тохируулах', () => {
  it('үүсгэх, засах, унтраах, устгах', async () => {
    const made = await make(boss, { frequency: 'weekly', weekday: 1, recipient_ids: [boss.id, limited.id, boss.id] });
    expect(made).toMatchObject({ template_name: 'Өглөөний гүйлт', weekday: 1, month_day: null, enabled: true, last_run_at: null, can_edit: true, mine: true });
    expect(made.recipients).toHaveLength(2);
    expect(made.recipients[0]).toMatchObject({ state: null, error: null });
    const at = new Date(made.next_run_at ?? '');
    const local = new Intl.DateTimeFormat('en-GB', { timeZone: made.timezone, weekday: 'long', hour: '2-digit', minute: '2-digit' }).format(at);
    expect(local).toBe('Monday 08:00');
    expect(at.getTime()).toBeGreaterThan(Date.now());

    const off = await api.put(`${URL}/${made.id}`, boss, body({ frequency: 'monthly', month_day: 5, enabled: false, recipient_ids: [limited.id] }));
    expect(off.json()).toMatchObject({ frequency: 'monthly', weekday: null, month_day: 5, enabled: false, next_run_at: null, mine: false, recipients: [{ id: limited.id }] });
    // Хуваарьтай загварыг устгахгүй.
    expect((await api.delete(`/v1/reports/templates/${template}`, boss)).statusCode).toBe(409);
    expect((await api.delete(`${URL}/${made.id}`, boss)).statusCode).toBe(204);
    expect(await list(boss)).toEqual([]);
    expect((await api.delete(`/v1/reports/templates/${template}`, boss)).statusCode).toBe(204);
  });

  it('энгийн хэрэглэгч: зөвхөн өөртөө, бусдынхыг өөрчлөхгүй, татгалзаж болно', async () => {
    const people = async (who: SeedUser) => ((await api.get('/v1/reports/recipients', who)).json() as { data: { id: string; me: boolean }[] }).data;
    expect(await people(limited)).toMatchObject([{ id: limited.id, me: true }]);
    expect((await people(boss)).length).toBeGreaterThan(1);
    expect((await api.post(URL, limited, body())).statusCode).toBe(403);
    const own = await make(limited, { recipient_ids: [limited.id] });
    const hidden = await make(boss);
    const shared = await make(boss, { recipient_ids: [boss.id, limited.id] });
    expect((await list(limited)).map((x) => [x.id, x.can_edit]).sort()).toEqual([[own.id, true], [shared.id, false]].sort());
    expect((await api.put(`${URL}/${shared.id}`, limited, body())).statusCode).toBe(403);
    expect((await api.delete(`${URL}/${shared.id}`, limited)).statusCode).toBe(403);
    expect((await api.delete(`${URL}/${hidden.id}`, limited)).statusCode).toBe(404);
    // Админ нэмсэн хүнийг зохиогч нь хадгалж болно, шинээр нэмэхгүй.
    await api.put(`${URL}/${own.id}`, boss, body({ recipient_ids: [limited.id, boss.id] }));
    expect((await api.put(`${URL}/${own.id}`, limited, body({ hour: 9, recipient_ids: [limited.id, boss.id] }))).statusCode).toBe(200);
    expect((await api.delete(`${URL}/${shared.id}/recipients/me`, limited)).statusCode).toBe(204);
    expect((await api.delete(`${URL}/${shared.id}/recipients/me`, limited)).statusCode).toBe(404);
    expect((await list(limited)).map((x) => x.id)).toEqual([own.id]);
  });

  it('буруу хүсэлт, хязгаар', async () => {
    for (const x of [
      { frequency: 'hourly' }, { hour: 24 }, { hour: 8.5 }, { weekday: 1 }, { frequency: 'weekly' }, { frequency: 'weekly', weekday: 8 },
      { frequency: 'monthly', month_day: 29 }, { recipient_ids: [] }, { recipient_ids: ['x'] }, { template_id: 'x' }, { extra: 1 },
    ]) {
      expect((await api.post(URL, boss, body(x))).statusCode, JSON.stringify(x)).toBe(400);
    }
    expect((await api.put(`${URL}/x`, boss, body())).statusCode).toBe(400);
    expect((await api.post(URL, boss, body({ template_id: boss.id }))).statusCode).toBe(422);
    expect((await api.post(URL, boss, body({ recipient_ids: [template] }))).statusCode).toBe(422);
    await owner.query(`INSERT INTO report_schedules (tenant_id, template_id, frequency, hour, next_run_at)
      SELECT $1, $2, 'daily', 1, now() + interval '1 day' FROM generate_series(1, 49)`, [t.tenant.id, template]);
    const codes = await Promise.all([1, 2, 3].map(async () => (await api.post(URL, boss, body())).statusCode));
    expect(codes.sort()).toEqual([201, 409, 409]);
  });
});

describe('илгээх', () => {
  it('хүлээн авагч бүрд өөрийнх нь машинаар тайлан, холбоостой и-мэйл', async () => {
    await make(boss, { recipient_ids: [boss.id, limited.id] });
    await due();
    await soon(() => { expect(mails).toHaveLength(2); });
    const [own] = await runs(limited);
    const [all] = await runs(boss);
    expect(all).toMatchObject({ status: 'done', schedule_name: 'Өглөөний гүйлт', scope_label: 'Бүх машин' });
    expect(own?.units_total).toBeLessThan(all?.units_total ?? 0);
    expect(own?.from_date).toBe(own?.to_date);
    const mail = mails.map(textOf).find((m) => m.includes(limited.email)) ?? '';
    expect(mail).toContain(`http://localhost:3000/reports?id=${own?.id ?? '?'}`);
    expect(mail).toContain(`(нийт ${String(own?.units_total)})`);
    expect(mail).not.toContain(all?.id);
    await soon(async () => { expect((await list(boss))[0]?.recipients.map((r) => r.state)).toEqual(['sent', 'sent']); });
    // Гараар захиалсанд и-мэйл явахгүй.
    const manual = await api.post('/v1/reports/runs', boss, { tables: ['summary'], scope: { all: true }, from_date: '2026-11-02', to_date: '2026-11-02' });
    const id = (manual.json() as RunView).id;
    await soon(async () => { expect((await runs(boss)).find((r) => r.id === id)).toMatchObject({ status: 'done', schedule_name: null }); });
    expect(mails).toHaveLength(2);
  });

  it('гарч чадаагүй, хаяг буруу: шалтгаан хуваарьт харагдана', async () => {
    await make(boss, { recipient_ids: [boss.id, limited.id] });
    await owner.query(`UPDATE users SET email = 'rejected@x.test' WHERE id = $1`, [limited.id]);
    await owner.query('UPDATE users SET status = $2 WHERE id = $1', [boss.id, 'disabled']);
    try {
      await due();
      await soon(async () => {
        const { rows } = await owner.query('SELECT mail_state, mail_error FROM report_runs');
        expect(rows).toEqual([{ mail_state: 'failed', mail_error: 'email_rejected' }]);
      });
    } finally {
      await owner.query('UPDATE users SET status = $2 WHERE id = $1', [boss.id, 'active']);
      await owner.query('UPDATE users SET email = $2 WHERE id = $1', [limited.id, limited.email]);
    }
    const got = (await list(boss))[0]?.recipients ?? [];
    expect(got.find((r) => r.id === boss.id)).toMatchObject({ state: 'failed', error: 'no_access' });
    expect(got.find((r) => r.id === limited.id)).toMatchObject({ state: 'failed', error: 'email_rejected' });
    expect(mails).toHaveLength(0);
  });
});
