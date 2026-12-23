import { createTransport } from 'nodemailer';
import { compose, composeReport, html, plain, type Text } from './messages';
import type { Outcome, ReportMail, Send } from './types';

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
}

const LOCAL = new Set(['localhost', '127.0.0.1', '::1']);

export function emailSender(o: SmtpOptions): { send: Send; sendReport: (r: ReportMail) => Promise<Outcome>; close: () => void } {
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
  const deliver = async (to: { address: string; name: string }, id: string, text: Text, footer: { label: string; url: string }): Promise<Outcome> => {
    try {
      await transport.sendMail({
        from: o.from,
        to,
        subject: text.subject,
        text: plain(text),
        html: html(text, footer),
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
      const footer = { label: 'Мэдэгдлээ тохируулах', url: `${o.webUrl}/settings/notifications` };
      return deliver({ address: email, name: name ?? '' }, m.message_id, compose(m, o.webUrl), footer);
    },
    sendReport: (r) =>
      deliver({ address: r.email, name: r.name }, `report-${r.id}`, composeReport(r, o.webUrl), {
        label: 'Хуваарьт тайлангаа тохируулах',
        url: `${o.webUrl}/reports/schedules`,
      }),
  };
}
