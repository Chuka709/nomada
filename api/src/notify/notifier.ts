import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Histogram } from '../common/metrics';
import { NotifyDb } from '../db/notify-db';
import { LoginEventSource } from '../idp/login-events';
import { AuditPurge } from './audit-purge';
import { emailSender } from './email-sender';
import { LoginEventCollector } from './login-collector';
import type { NotifyEnv } from './notify-env';
import { alertPushSender, driverPushSender, pushPoster } from './push-sender';
import { briefSender, pollTelegram, telegramSender } from './telegram';
import { newInvite } from '../driver-app/invite';
import type { Channel, ClosingMail, DataExportMail, DocumentMail, DriverPush, InvoiceMail, LoginMail, MaintenanceMail, Message, MorningBrief, ReportMail, Send, SupportMail } from './types';
import { webhookSender } from './webhook-sender';
import { ChannelWorker } from './worker';

type Worker = Pick<ChannelWorker<Message>, 'channel' | 'counts' | 'lastClaimAt' | 'paused' | 'run' | 'stop'>;
export type Log = (level: 'info' | 'warn', text: string) => void;
/** Үүнээс удаан дараалал уншаагүй бол процесс гацсан. */
const STUCK_MS = 60_000;

export interface Notifier {
  port: number;
  close(): Promise<void>;
}

/** Анхааруулга хүргэгч (ADR-0019 §7): тохируулсан суваг бүрд нэг давталт, Telegram-ийн холболт, /healthz ба /metrics. */
export async function startNotifier(env: NotifyEnv, log: Log): Promise<Notifier> {
  const db = new NotifyDb(
    {
      connectionString: env.NOTIFY_DATABASE_URL,
      role: env.NOTIFY_DB_ROLE,
      max: env.NOTIFY_DB_POOL_MAX,
      connectTimeoutMs: env.NOTIFY_DB_CONNECT_TIMEOUT_MS,
      statementTimeoutMs: env.NOTIFY_DB_STATEMENT_TIMEOUT_MS,
    },
    (code) => {
      log('warn', `сул холболтын алдаа ${code}`);
    },
  );
  try {
    await db.assertSafe();
  } catch (err) {
    await db.close();
    throw err;
  }

  const delivery = new Histogram('notify_delivery_seconds', 'channel', [1, 2.5, 5, 10, 30, 60, 300]);
  const workers: Worker[] = [];
  const add = (channel: Channel, send: Send, concurrency: number): void => {
    workers.push(
      new ChannelWorker<Message>(
        { claim: (n) => db.claim(channel, n), finish: (m, r, ms) => db.finish(m.message_id, r, ms) },
        { channel, send, concurrency, pollMs: env.NOTIFY_POLL_MS, log, delivery: { histogram: delivery, since: dueSince } },
      ),
    );
  };
  const timeoutMs = env.NOTIFY_SEND_TIMEOUT_MS;
  const mail = env.SMTP_HOST
    ? emailSender({
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        secure: env.SMTP_SECURE,
        user: env.SMTP_USER,
        password: env.SMTP_PASSWORD,
        from: env.SMTP_FROM,
        webUrl: env.WEB_URL,
        timeoutMs,
        support: env.SUPPORT_EMAIL && env.ADMIN_WEB_URL ? { email: env.SUPPORT_EMAIL, adminUrl: env.ADMIN_WEB_URL } : undefined,
      })
    : null;
  if (mail) {
    if (!env.SUPPORT_EMAIL) log('warn', 'SUPPORT_EMAIL алга: шинэ хүсэлтийг манайд и-мэйлээр мэдэгдэхгүй');
    add('email', mail.send, 5);
    // Тайлангийн мэдэгдэл анхааруулгын дарааллыг хүлээлгэхгүй: тусдаа давталт.
    workers.push(
      new ChannelWorker<ReportMail>(
        { claim: (n) => db.claimReports(n), finish: (m, r) => db.finishReport(m, r) },
        { channel: 'report_email', send: mail.sendReport, concurrency: 2, pollMs: env.NOTIFY_POLL_MS, log },
      ),
      new ChannelWorker<DocumentMail>(
        { claim: (n) => db.claimDocuments(n), finish: (m, r) => db.finishDocuments(m, r) },
        { channel: 'document_email', send: mail.sendDocuments, concurrency: 2, pollMs: env.NOTIFY_POLL_MS, log },
      ),
      new ChannelWorker<MaintenanceMail>(
        { claim: (n) => db.claimMaintenance(n), finish: (m, r) => db.finishMaintenance(m, r) },
        { channel: 'maintenance_email', send: mail.sendMaintenance, concurrency: 2, pollMs: env.NOTIFY_POLL_MS, log },
      ),
      new ChannelWorker<LoginMail>(
        { claim: (n) => db.claimLogins(n), finish: (m, r) => db.finishLogin(m, r) },
        { channel: 'login_email', send: mail.sendLogin, concurrency: 2, pollMs: env.NOTIFY_POLL_MS, log },
      ),
      new ChannelWorker<DataExportMail>(
        { claim: (n) => db.claimDataExports(n), finish: (m, r) => db.finishDataExport(m, r) },
        {
          channel: 'data_export_email',
          send: async (m) => {
            // Санд зөвхөн hash: token нь энэ захидлаас өөр хаана ч байхгүй.
            const { token, hash } = newInvite(m.tenant_id, 'exp');
            if (!(await db.armDataExport(m, hash))) return { ok: false, error: 'stale', code: null };
            return mail.sendDataExport(m, token);
          },
          concurrency: 1,
          pollMs: env.NOTIFY_POLL_MS,
          log,
        },
      ),
      new ChannelWorker<ClosingMail>(
        { claim: (n) => db.claimClosings(n), finish: (m, r) => db.finishClosing(m, r) },
        { channel: 'closing_email', send: mail.sendClosing, concurrency: 1, pollMs: env.NOTIFY_POLL_MS, log },
      ),
      new ChannelWorker<SupportMail>(
        { claim: (n) => db.claimSupport(n, env.SUPPORT_EMAIL !== undefined), finish: (m, r) => db.finishSupport(m, r) },
        { channel: 'support_email', send: mail.sendSupport, concurrency: 2, pollMs: env.NOTIFY_POLL_MS, log },
      ),
      new ChannelWorker<InvoiceMail>(
        { claim: (n) => db.claimInvoices(n), finish: (m, r) => db.finishInvoice(m, r) },
        {
          channel: 'invoice_email',
          send: async (m) => mail.sendInvoice(m, m.kind === 'issued' ? await db.invoiceUnits(m) : []),
          concurrency: 2,
          pollMs: env.NOTIFY_POLL_MS,
          log,
        },
      ),
    );
  } else log('warn', 'SMTP_HOST алга: и-мэйл илгээхгүй');
  const telegram = env.TELEGRAM_BOT_TOKEN
    ? { token: env.TELEGRAM_BOT_TOKEN, apiUrl: env.TELEGRAM_API_URL, webUrl: env.WEB_URL, timeoutMs }
    : null;
  if (telegram) add('telegram', telegramSender(telegram), 10);
  else log('warn', 'TELEGRAM_BOT_TOKEN алга: Telegram илгээхгүй');
  if (mail || telegram) {
    workers.push(
      new ChannelWorker<MorningBrief>(
        { claim: (n) => db.claimBriefs(n), finish: (m, r) => db.finishBrief(m, r) },
        { channel: 'brief', send: briefSender(mail?.sendBrief ?? null, telegram), concurrency: 5, pollMs: env.NOTIFY_POLL_MS, log },
      ),
    );
  }
  if (env.WEBHOOK_SECRET_KEY) {
    add('webhook', webhookSender({ key: env.WEBHOOK_SECRET_KEY, policy: { allowLocal: env.WEBHOOK_ALLOW_LOCAL }, timeoutMs }), 64);
  } else {
    log('warn', 'WEBHOOK_SECRET_KEY алга: webhook илгээхгүй');
  }

  if (env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT) {
    const post = pushPoster({
      privateKey: env.VAPID_PRIVATE_KEY,
      subject: env.VAPID_SUBJECT,
      policy: { allowLocal: env.PUSH_ALLOW_LOCAL },
      timeoutMs,
    });
    add('push', alertPushSender(post, (tenant, d) => db.dropPushDevice(tenant, d)), 32);
    workers.push(
      new ChannelWorker<DriverPush>(
        { claim: (n) => db.claimPushes(n), finish: (m, r) => db.finishPush(m, r) },
        { channel: 'driver_push', send: driverPushSender(post), concurrency: 32, pollMs: env.NOTIFY_POLL_MS, log },
      ),
    );
  } else {
    log('warn', 'VAPID_PRIVATE_KEY алга: push илгээхгүй');
  }

  const stop = new AbortController();
  const audit = new AuditPurge(db, { log });
  const logins: LoginEventCollector[] = [];
  for (const [realm, issuer, clientSecret] of [
    ['staff', env.LOGIN_EVENTS_REALM_URL, env.LOGIN_EVENTS_CLIENT_SECRET],
    ['driver', env.LOGIN_EVENTS_DRIVER_REALM_URL, env.LOGIN_EVENTS_DRIVER_CLIENT_SECRET],
    ['installer', env.LOGIN_EVENTS_INSTALLER_REALM_URL, env.LOGIN_EVENTS_INSTALLER_CLIENT_SECRET],
  ] as const) {
    if (!issuer || !clientSecret) {
      log('warn', `нэвтрэлтийн түүх (${realm}): тохиргоо алга, цуглуулахгүй`);
      continue;
    }
    const source = new LoginEventSource({ issuer, clientId: env.LOGIN_EVENTS_CLIENT_ID, clientSecret, timeoutMs });
    logins.push(new LoginEventCollector(db, { realm, page: (from, first, max) => source.page(from, first, max), pollMs: env.LOGIN_EVENTS_POLL_MS, log }));
  }
  const server = createServer((req, res) => {
    void respond(req.url ?? '', workers, db, logins, audit, delivery).then(({ status, body }) => {
      res.writeHead(status, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' }).end(body);
    });
  });
  await listen(server, env.NOTIFY_PORT, env.NOTIFY_HOST);

  const running = workers.map((w) => w.run());
  if (telegram && env.TELEGRAM_POLL) {
    running.push(
      pollTelegram(telegram, db, stop.signal, (what) => {
        log('warn', `telegram: мессеж уншиж чадсангүй: ${what}`);
      }),
    );
  }
  for (const l of logins) running.push(l.run(stop.signal));
  running.push(audit.run(stop.signal));
  log('info', `ажиллаж байна: ${workers.map((w) => w.channel).join(', ') || 'суваг алга'}`);

  return {
    port: (server.address() as AddressInfo).port,
    async close() {
      stop.abort();
      for (const w of workers) w.stop();
      await Promise.all(running);
      mail?.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    },
  };
}

/** Нэгтгэсэн мэдэгдлийг зориуд хүлээлгэдэг тул хурдны SLO-д зөвхөн ганц анхааруулга орно. */
export const dueSince = (m: Message): Date | null => (m.total === 1 ? (m.items[0]?.created_at ?? null) : null);

const listen = (server: Server, port: number, host: string): Promise<void> =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

async function respond(
  url: string,
  workers: Worker[],
  db: NotifyDb,
  logins: LoginEventCollector[],
  audit: AuditPurge,
  delivery: Histogram,
): Promise<{ status: number; body: string }> {
  if (url === '/healthz') {
    const stuck = workers.filter((w) => Date.now() - w.lastClaimAt > STUCK_MS).map((w) => w.channel);
    return stuck.length === 0 ? { status: 200, body: 'ok\n' } : { status: 503, body: `гацсан: ${stuck.join(', ')}\n` };
  }
  if (url !== '/metrics') return { status: 404, body: '' };
  const lines = ['# TYPE notify_messages_total counter'];
  for (const w of workers) {
    for (const [result, n] of Object.entries(w.counts)) {
      lines.push(`notify_messages_total{channel="${w.channel}",result="${result}"} ${String(n)}`);
    }
  }
  lines.push(...delivery.lines(), '# TYPE notify_paused gauge');
  for (const w of workers) lines.push(`notify_paused{channel="${w.channel}"} ${w.paused ? '1' : '0'}`);
  if (logins.length > 0) {
    lines.push('# TYPE notify_login_events_total counter', ...logins.map((l) => `notify_login_events_total{realm="${l.realm}"} ${String(l.recorded)}`));
    lines.push(
      '# TYPE notify_login_events_last_success_timestamp_seconds gauge',
      ...logins.map((l) => `notify_login_events_last_success_timestamp_seconds{realm="${l.realm}"} ${String(Math.floor((l.lastSuccessAt ?? 0) / 1000))}`),
    );
  }
  lines.push('# TYPE notify_audit_purged_total counter', `notify_audit_purged_total ${String(audit.deleted)}`);
  lines.push(
    '# TYPE notify_audit_purge_last_success_timestamp_seconds gauge',
    `notify_audit_purge_last_success_timestamp_seconds ${String(Math.floor((audit.lastSuccessAt ?? 0) / 1000))}`,
  );
  let up = 1;
  try {
    const rows = await db.backlog();
    lines.push('# TYPE notify_pending gauge', ...rows.map((r) => `notify_pending{channel="${r.channel}"} ${String(r.pending)}`));
    lines.push(
      '# TYPE notify_oldest_due_seconds gauge',
      ...rows.map((r) => `notify_oldest_due_seconds{channel="${r.channel}"} ${String(r.oldest_s)}`),
    );
  } catch {
    up = 0;
  }
  lines.push('# TYPE notify_database_up gauge', `notify_database_up ${String(up)}`);
  return { status: 200, body: `${lines.join('\n')}\n` };
}
