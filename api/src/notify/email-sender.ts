import { createTransport } from 'nodemailer';
import { FILE_TYPE, fileName, invoicePdf, type InvoiceUnitRow, invoiceXlsx } from '../billing/invoice-files';
import { type Language, translator } from '../i18n/t';
import { compose, composeBrief, composeClosing, composeDataExport, composeDocuments, composeInvoice, composeLogin, composeMaintenance, composeReport, composeSupport, html, plain, type Text } from './messages';
import type { ClosingMail, DataExportMail, DocumentMail, InvoiceMail, LoginMail, MaintenanceMail, MorningBrief, Outcome, ReportMail, Send, SupportMail } from './types';

export interface SmtpOptions {
  host: string;
  port: number;
  /** true — эхнээсээ TLS (465); false — STARTTLS (local-аас бусад хостод заавал). */
  secure: boolean;
  user?: string | undefined;
  password?: string | undefined;
  from: string;
  webUrl: string;
  timeoutMs: number;
  /** Харилцагчийн хүсэлтийн мэдэгдэл очих манай хайрцаг, админ вэбийн хаяг. */
  support?: { email: string; adminUrl: string } | undefined;
}

/** i18n-raw: манай хайрцаг. */
const SUPPORT_NAME = 'Nomada дэмжлэг';
const LOCAL = new Set(['localhost', '127.0.0.1', '::1']);

interface Attachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

export function emailSender(o: SmtpOptions): {
  send: Send;
  sendReport: (r: ReportMail) => Promise<Outcome>;
  sendInvoice: (m: InvoiceMail, units: readonly InvoiceUnitRow[]) => Promise<Outcome>;
  sendMaintenance: (m: MaintenanceMail) => Promise<Outcome>;
  sendDocuments: (m: DocumentMail) => Promise<Outcome>;
  sendLogin: (m: LoginMail) => Promise<Outcome>;
  sendBrief: (m: MorningBrief) => Promise<Outcome>;
  sendDataExport: (m: DataExportMail, token: string) => Promise<Outcome>;
  sendClosing: (m: ClosingMail) => Promise<Outcome>;
  sendSupport: (m: SupportMail) => Promise<Outcome>;
  close: () => void;
} {
  const transport = createTransport({
    host: o.host,
    port: o.port,
    secure: o.secure,
    requireTLS: !o.secure && !LOCAL.has(o.host),
    ...(o.user === undefined ? {} : { auth: { user: o.user, pass: o.password ?? '' } }),
    pool: true,
    maxConnections: 5,
    connectionTimeout: o.timeoutMs,
    greetingTimeout: o.timeoutMs,
    socketTimeout: o.timeoutMs,
    dnsTimeout: o.timeoutMs,
    // Агуулгад файл, URL-аас уншуулахгүй.
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const deliver = async (
    to: { address: string; name: string },
    id: string,
    text: Text,
    lang: Language,
    footer: { label: string; url: string },
    attachments: Attachment[] = [],
  ): Promise<Outcome> => {
    try {
      await transport.sendMail({
        from: o.from,
        to,
        subject: text.subject,
        text: plain(text),
        html: html(text, footer, lang),
        attachments,
        // Дахин илгээсэн хуулбарыг шуудангийн програм давхардуулахгүй.
        messageId: `<${id}@notify.nomada>`,
        headers: { 'Auto-Submitted': 'auto-generated' },
      });
      return { ok: true, code: 250 };
    } catch (err) {
      const e = err as { responseCode?: number; command?: string };
      const code = e.responseCode ?? null;
      // Хүлээн авагчийн хаягийг сервер бүрмөсөн татгалзсан.
      if (code !== null && code >= 500 && e.command === 'RCPT TO') {
        return { ok: false, error: 'email_rejected', code, permanent: true };
      }
      return { ok: false, error: 'email_service', code, service: true };
    }
  };
  return {
    close: () => {
      transport.close();
    },
    send: async (m) => {
      const { email, name } = m.target;
      if (!email) return { ok: false, error: 'config', code: null, permanent: true };
      const footer = { label: translator(m.language)('Мэдэгдлээ тохируулах'), url: `${o.webUrl}/settings/notifications` };
      return deliver({ address: email, name: name ?? '' }, m.message_id, compose(m, o.webUrl), m.language, footer);
    },
    sendReport: (r) =>
      deliver({ address: r.email, name: r.name }, `report-${r.id}`, composeReport(r, o.webUrl), r.language, {
        label: translator(r.language)('Хуваарьт тайлангаа тохируулах'),
        url: `${o.webUrl}/reports/schedules`,
      }),
    sendDocuments: (m) =>
      deliver({ address: m.email, name: m.name }, m.message_id, composeDocuments(m, o.webUrl), m.language, {
        label: translator(m.language)('Машины баримт'),
        url: `${o.webUrl}/units/documents`,
      }),
    sendMaintenance: (m) =>
      deliver({ address: m.email, name: m.name }, m.message_id, composeMaintenance(m, o.webUrl), m.language, {
        label: translator(m.language)('Засвар үйлчилгээ'),
        url: `${o.webUrl}/units/maintenance`,
      }),
    sendLogin: (m) =>
      deliver({ address: m.email, name: m.name }, m.message_id, composeLogin(m, o.webUrl), m.language, {
        label: translator(m.language)('Энэ и-мэйлийг тохируулах'),
        url: `${o.webUrl}/settings/sessions`,
      }),
    sendBrief: (m) =>
      deliver({ address: m.email, name: m.name }, m.message_id, composeBrief(m, o.webUrl), m.language, { label: 'Nomada', url: o.webUrl }),
    sendDataExport: (m, token) =>
      deliver({ address: m.email, name: m.name }, `${m.message_id}-${String(m.attempt)}`, composeDataExport(m, token, o.webUrl), m.language, {
        label: 'Nomada',
        url: o.webUrl,
      }),
    sendClosing: (m) => deliver({ address: m.email, name: m.organization }, m.message_id, composeClosing(m, o.webUrl), m.language, { label: 'Nomada', url: o.webUrl }),
    sendSupport: async (m) => {
      const address = m.kind === 'inbox' ? o.support?.email : m.email;
      if (!address) return { ok: false, error: 'config', code: null, permanent: true };
      const name = m.kind === 'inbox' ? SUPPORT_NAME : m.user_name;
      const base = m.kind === 'inbox' ? (o.support?.adminUrl ?? '') : o.webUrl;
      return deliver({ address, name }, m.message_id, composeSupport(m, base), m.kind === 'inbox' ? 'mn' : m.language, { label: 'Nomada', url: base });
    },
    sendInvoice: async (m, units) => {
      const files: Attachment[] = [{ filename: fileName(m.doc, 'pdf'), content: await invoicePdf(m.doc), contentType: FILE_TYPE.pdf }];
      if (m.kind === 'issued' && units.length > 0) {
        files.push({ filename: fileName(m.doc, 'xlsx'), content: invoiceXlsx(m.doc, units), contentType: FILE_TYPE.xlsx });
      }
      const footer = { label: translator(m.language)('Бүх нэхэмжлэл'), url: `${o.webUrl}/settings/invoices` };
      return deliver({ address: m.email, name: m.name }, m.message_id, composeInvoice(m, o.webUrl), m.language, footer, files);
    },
  };
}
