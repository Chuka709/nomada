import { createTransport } from 'nodemailer';
import { compose, html, plain } from './messages';
import type { Send } from './types';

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

export function emailSender(o: SmtpOptions): { send: Send; close: () => void } {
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
  return {
    close: () => {
      transport.close();
    },
    send: async (m) => {
      const { email, name } = m.target;
      if (!email) return { ok: false, error: 'config', code: null, permanent: true };
      const text = compose(m, o.webUrl);
      try {
        await transport.sendMail({
          from: o.from,
          to: { address: email, name: name ?? '' },
          subject: text.subject,
          text: plain(text),
          html: html(text, o.webUrl),
          // Дахин илгээсэн хуулбарыг шуудангийн програм давхардуулахгүй.
          messageId: `<${m.message_id}@notify.nomada>`,
          headers: { 'Auto-Submitted': 'auto-generated' },
        });
        return { ok: true, code: 250 };
      } catch (err) {
        const e = err as { code?: string; responseCode?: number; command?: string };
        const code = e.responseCode ?? null;
        // Хүлээн авагчийн хаягийг сервер бүрмөсөн татгалзсан.
        if (code !== null && code >= 500 && e.command === 'RCPT TO') {
          return { ok: false, error: 'email_rejected', code, permanent: true };
        }
        return { ok: false, error: 'email_service', code, service: true };
      }
    },
  };
}
