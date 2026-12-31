import { Pool } from 'pg';
import type { LoginEvent } from '../idp/login-events';
import type { AuditPurgeDb } from '../notify/audit-purge';
import type { LoginEventDb, LoginRealm } from '../notify/login-collector';
import type { TelegramLinks } from '../notify/telegram';
import type { InvoiceUnitRow } from '../billing/invoice-files';
import type { Language } from '../i18n/t';
import { type Channel, ClosingMail, DataExportMail, DocumentMail, DriverPush, InvoiceMail, LoginMail, MaintenanceMail, Message, MorningBrief, type Outcome, ReportMail, SupportMail } from '../notify/types';
import { assertSafeFunctionLogin } from './platform-login';

export interface NotifyDbOptions {
  connectionString: string;
  role: string;
  max: number;
  connectTimeoutMs: number;
  statementTimeoutMs: number;
}

export interface Backlog {
  channel: string;
  pending: number;
  oldest_s: number;
}

/** Мөр бүрийг хүлээн авагчийн хэлтэй нь (ADR-0032). */
const mailsWithLanguage = (claim: string): string => `SELECT c.*, app.mail_language('email', c.tenant_id, c.email) AS language FROM app.${claim} c`;
/** `message_id` нь энэ claim-ээр сая олгогдсон: функц VOLATILE тул харна. */
const CLAIM_ALERTS = "SELECT c.*, app.mail_language('alert', c.tenant_id, c.message_id::text) AS language, app.alert_measures(c.tenant_id, c.message_id) AS measures FROM app.claim_notifications($1, $2) c";

/**
 * Хүргэгч процессын сан (ADR-0019 §7): бүх tenant-ийн дарааллыг авдаг тул withTenant()-гүй, зөвхөн `gps_notify`-д
 * зөвшөөрсөн SECURITY DEFINER функцуудыг дуудна. Хүснэгтэд шууд эрхгүйг эхлэхдээ шалгана.
 */
export class NotifyDb implements TelegramLinks, LoginEventDb, AuditPurgeDb {
  readonly #pool: Pool;
  readonly #role: string;

  constructor(o: NotifyDbOptions, onIdleError: (code: string) => void) {
    this.#role = o.role;
    this.#pool = new Pool({
      connectionString: o.connectionString,
      max: o.max,
      connectionTimeoutMillis: o.connectTimeoutMs,
      idleTimeoutMillis: 30_000,
      statement_timeout: o.statementTimeoutMs,
      // Сервер хариу өгөхгүй гацсан холболт дээр ч мөнхөд хүлээхгүй.
      query_timeout: o.statementTimeoutMs + 5_000,
      application_name: 'nomada-notify',
    });
    this.#pool.on('error', (err: Error & { code?: string }) => {
      onIdleError(err.code ?? 'unknown');
    });
  }

  assertSafe(): Promise<void> {
    return assertSafeFunctionLogin(this.#pool, this.#role, 'Notify');
  }

  async claim(channel: Channel, limit: number): Promise<Message[]> {
    const { rows } = await this.#pool.query(CLAIM_ALERTS, [channel, limit]);
    return rows.map((r) => Message.parse(r));
  }

  async finish(messageId: string, r: Outcome, ms: number): Promise<string> {
    const { rows } = await this.#pool.query<{ r: string }>(
      'SELECT app.finish_notification($1, $2, $3, $4, $5, $6, $7) AS r',
      r.ok
        ? [messageId, true, false, null, r.code, ms, null]
        : [messageId, false, r.permanent ?? false, r.error, r.code, ms, r.retryAfterS === undefined ? null : Math.ceil(r.retryAfterS)],
    );
    return rows[0]?.r ?? 'stale';
  }

  async claimReports(limit: number): Promise<ReportMail[]> {
    const { rows } = await this.#pool.query(mailsWithLanguage('claim_report_mails($1)'), [limit]);
    return rows.map((r) => ReportMail.parse(r));
  }

  async finishReport(m: ReportMail, r: Outcome): Promise<string> {
    const { rows } = await this.#pool.query<{ r: string }>('SELECT app.finish_report_mail($1, $2, $3, $4, $5, $6) AS r', [
      m.tenant_id, m.id, m.attempt, r.ok, r.ok ? false : (r.permanent ?? false), r.ok ? null : r.error,
    ]);
    return rows[0]?.r ?? 'stale';
  }

  async claimInvoices(limit: number): Promise<InvoiceMail[]> {
    const { rows } = await this.#pool.query(mailsWithLanguage('claim_invoice_mails($1)'), [limit]);
    return rows.map((r) => InvoiceMail.parse(r));
  }

  async invoiceUnits(m: InvoiceMail): Promise<InvoiceUnitRow[]> {
    const { rows } = await this.#pool.query<InvoiceUnitRow>(
      'SELECT month, unit_id::text, unit_name, plate_number, item, amount::text FROM app.invoice_mail_units($1, $2)', [m.tenant_id, m.invoice_id],
    );
    return rows;
  }

  async finishInvoice(m: InvoiceMail, r: Outcome): Promise<string> {
    const { rows } = await this.#pool.query<{ r: string }>('SELECT app.finish_invoice_mail($1, $2, $3, $4, $5, $6, $7, $8) AS r', [
      m.tenant_id, m.invoice_id, m.kind, m.user_id, m.attempt, r.ok, r.ok ? false : (r.permanent ?? false), r.ok ? null : r.error,
    ]);
    return rows[0]?.r ?? 'stale';
  }

  async claimDocuments(limit: number): Promise<DocumentMail[]> {
    const { rows } = await this.#pool.query(mailsWithLanguage('claim_document_mails($1)'), [limit]);
    return rows.map((r) => DocumentMail.parse(r));
  }

  async finishDocuments(m: DocumentMail, r: Outcome): Promise<string> {
    const { rows } = await this.#pool.query<{ r: string }>('SELECT app.finish_document_mail($1, $2, $3, $4, $5, $6, $7) AS r', [
      m.tenant_id, m.user_id, m.day, m.attempt, r.ok, r.ok ? false : (r.permanent ?? false), r.ok ? null : r.error,
    ]);
    return rows[0]?.r ?? 'stale';
  }

  async claimMaintenance(limit: number): Promise<MaintenanceMail[]> {
    const { rows } = await this.#pool.query(mailsWithLanguage('claim_maintenance_mails($1)'), [limit]);
    return rows.map((r) => MaintenanceMail.parse(r));
  }

  async finishMaintenance(m: MaintenanceMail, r: Outcome): Promise<string> {
    const { rows } = await this.#pool.query<{ r: string }>('SELECT app.finish_maintenance_mail($1, $2, $3, $4, $5, $6, $7) AS r', [
      m.tenant_id, m.user_id, m.day, m.attempt, r.ok, r.ok ? false : (r.permanent ?? false), r.ok ? null : r.error,
    ]);
    return rows[0]?.r ?? 'stale';
  }

  async claimBriefs(limit: number): Promise<MorningBrief[]> {
    const { rows } = await this.#pool.query(mailsWithLanguage('claim_morning_briefs($1)'), [limit]);
    return rows.map((r) => MorningBrief.parse(r));
  }

  async finishBrief(m: MorningBrief, r: Outcome): Promise<string> {
    const { rows } = await this.#pool.query<{ r: string }>('SELECT app.finish_morning_brief($1, $2, $3, $4, $5, $6, $7) AS r', [
      m.tenant_id, m.user_id, m.day, m.attempt, r.ok, r.ok ? false : (r.permanent ?? false), r.ok ? null : r.error,
    ]);
    return rows[0]?.r ?? 'stale';
  }

  async claimDataExports(limit: number): Promise<DataExportMail[]> {
    const { rows } = await this.#pool.query(mailsWithLanguage('claim_data_export_mails($1)'), [limit]);
    return rows.map((r) => DataExportMail.parse(r));
  }

  async armDataExport(m: DataExportMail, hash: Buffer): Promise<boolean> {
    const { rows } = await this.#pool.query<{ ok: boolean }>('SELECT app.arm_data_export_link($1, $2, $3, $4, $5) AS ok', [
      m.tenant_id, m.export_id, m.user_id, m.attempt, hash,
    ]);
    return rows[0]?.ok ?? false;
  }

  async finishDataExport(m: DataExportMail, r: Outcome): Promise<string> {
    const { rows } = await this.#pool.query<{ r: string }>('SELECT app.finish_data_export_mail($1, $2, $3, $4, $5, $6, $7) AS r', [
      m.tenant_id, m.export_id, m.user_id, m.attempt, r.ok, r.ok ? false : (r.permanent ?? false), r.ok ? null : r.error,
    ]);
    return rows[0]?.r ?? 'stale';
  }

  async claimClosings(limit: number): Promise<ClosingMail[]> {
    const { rows } = await this.#pool.query('SELECT c.*, app.closing_mail_language(c.id) AS language FROM app.claim_closing_mails($1) c', [limit]);
    return rows.map((r) => ClosingMail.parse(r));
  }

  async finishClosing(m: ClosingMail, r: Outcome): Promise<string> {
    const { rows } = await this.#pool.query<{ r: string }>('SELECT app.finish_closing_mail($1, $2, $3, $4, $5) AS r', [
      m.id, m.attempt, r.ok, r.ok ? false : (r.permanent ?? false), r.ok ? null : r.error,
    ]);
    return rows[0]?.r ?? 'stale';
  }

  async claimLogins(limit: number): Promise<LoginMail[]> {
    const { rows } = await this.#pool.query(mailsWithLanguage('claim_login_mails($1)'), [limit]);
    return rows.map((r) => LoginMail.parse(r));
  }

  async finishLogin(m: LoginMail, r: Outcome): Promise<string> {
    const { rows } = await this.#pool.query<{ r: string }>('SELECT app.finish_login_mail($1, $2, $3, $4, $5, $6, $7) AS r', [
      m.tenant_id, m.user_id, m.session_id, m.attempt, r.ok, r.ok ? false : (r.permanent ?? false), r.ok ? null : r.error,
    ]);
    return rows[0]?.r ?? 'stale';
  }

  async loginEventsSince(realm: LoginRealm): Promise<Date | null> {
    const { rows } = await this.#pool.query<{ at: Date | null }>('SELECT app.login_events_since($1) AS at', [realm]);
    return rows[0]?.at ?? null;
  }

  async recordLoginEvents(realm: LoginRealm, events: LoginEvent[]): Promise<number> {
    const { rows } = await this.#pool.query<{ n: number }>('SELECT app.record_login_events($1::jsonb, $2) AS n', [JSON.stringify(events), realm]);
    return rows[0]?.n ?? 0;
  }

  /** Үйлдлийн бүртгэл ба API түлхүүрийн уншилтынх (ADR-0047): хугацаа нь ижил, 1 жил. */
  async purgeAuditLog(limit: number): Promise<number> {
    const { rows } = await this.#pool.query<{ n: number }>('SELECT app.purge_audit_log($1) + app.purge_api_key_reads($1) AS n', [limit]);
    return rows[0]?.n ?? 0;
  }

  async dropPushDevice(tenant: string, d: { id: string; endpoint: string }): Promise<void> {
    await this.#pool.query('SELECT app.drop_push_device($1, $2, $3)', [tenant, d.id, d.endpoint]);
  }

  async claimPushes(limit: number): Promise<DriverPush[]> {
    const { rows } = await this.#pool.query('SELECT * FROM app.claim_driver_pushes($1)', [limit]);
    return rows.map((r) => DriverPush.parse(r));
  }

  async finishPush(m: DriverPush, r: Outcome): Promise<string> {
    const { rows } = await this.#pool.query<{ r: string }>('SELECT app.finish_driver_push($1, $2, $3, $4, $5, $6, $7, $8, $9) AS r', [
      m.tenant_id, m.device_id, m.kind, m.claim_id, r.ok, !r.ok && (r.gone ?? false), !r.ok && (r.permanent ?? false),
      r.ok ? null : `${r.error}${r.code === null ? '' : ` ${String(r.code)}`}`,
      r.ok || r.retryAfterS === undefined ? null : Math.ceil(r.retryAfterS),
    ]);
    return rows[0]?.r ?? 'stale';
  }

  async link(codeHash: Buffer, chat: string, name: string): Promise<string | null> {
    const { rows } = await this.#pool.query<{ t: string | null }>('SELECT app.link_telegram($1, $2, $3) AS t', [codeHash, chat, name]);
    return rows[0]?.t ?? null;
  }

  async language(chat: string): Promise<Language> {
    const { rows } = await this.#pool.query<{ l: Language | null }>("SELECT app.mail_language('chat', NULL, $1) AS l", [chat]);
    return rows[0]?.l ?? 'mn';
  }

  async unlink(chat: string): Promise<number> {
    const { rows } = await this.#pool.query<{ n: number }>('SELECT app.unlink_telegram($1) AS n', [chat]);
    return rows[0]?.n ?? 0;
  }

  async claimSupport(limit: number, inbox: boolean): Promise<SupportMail[]> {
    const { rows } = await this.#pool.query(mailsWithLanguage('claim_support_mails($1, $2)'), [limit, inbox]);
    return rows.map((r) => SupportMail.parse(r));
  }
  async finishSupport(m: SupportMail, r: Outcome): Promise<string> {
    const { rows } = await this.#pool.query<{ r: string }>('SELECT app.finish_support_mail($1, $2, $3, $4, $5, $6) AS r', [
      m.tenant_id, m.id, m.attempt, r.ok, r.ok ? false : (r.permanent ?? false), r.ok ? null : r.error,
    ]);
    return rows[0]?.r ?? 'stale';
  }
  async backlog(): Promise<Backlog[]> {
    const { rows } = await this.#pool.query<Backlog>(
      `SELECT channel, pending::int AS pending, oldest_s FROM app.notification_backlog()
       UNION ALL SELECT 'report_email', pending::int, oldest_s FROM app.report_mail_backlog()
       UNION ALL SELECT 'invoice_email', pending::int, oldest_s FROM app.invoice_mail_backlog()
       UNION ALL SELECT 'document_email', pending::int, oldest_s FROM app.document_mail_backlog()
       UNION ALL SELECT 'maintenance_email', pending::int, oldest_s FROM app.maintenance_mail_backlog()
       UNION ALL SELECT 'login_email', pending::int, oldest_s FROM app.login_mail_backlog()
       UNION ALL SELECT 'data_export_email', pending::int, oldest_s FROM app.data_export_mail_backlog()
       UNION ALL SELECT 'closing_email', pending::int, oldest_s FROM app.closing_mail_backlog()
       UNION ALL SELECT 'support_email', pending::int, oldest_s FROM app.support_mail_backlog()
       UNION ALL SELECT 'brief', pending::int, oldest_s FROM app.morning_brief_backlog()
       UNION ALL SELECT 'driver_push', pending::int, oldest_s FROM app.driver_push_backlog() ORDER BY channel`,
    );
    return rows;
  }

  close(): Promise<void> {
    return this.#pool.end();
  }
}
