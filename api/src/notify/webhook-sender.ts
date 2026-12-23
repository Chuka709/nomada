import { createHmac } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { webhookBody } from './messages';
import { ForbiddenAddressError, guardedLookup, webhookUrlProblem, type UrlPolicy } from './net-guard';
import { open, webhookContext } from './secret-box';
import type { Outcome, Send } from './types';

export const sign = (secret: string, t: number, body: string): string =>
  `t=${String(t)},v1=${createHmac('sha256', secret).update(`${String(t)}.${body}`).digest('hex')}`;

export interface WebhookOptions {
  key: Buffer;
  policy: UrlPolicy;
  timeoutMs: number;
  lookup?: ReturnType<typeof guardedLookup>;
}

/** Redirect дагахгүй (3xx — алдаа), хариуны биеийг уншихгүй, холболт дахин ашиглахгүй: хаягийг удаа бүр шалгана. */
export function webhookSender(o: WebhookOptions): Send {
  const lookup = o.lookup ?? guardedLookup(o.policy);
  return (m) => {
    const { url, secret, webhook_id: id } = m.target;
    if (!url || !secret || !id) return Promise.resolve({ ok: false, error: 'config', code: null, permanent: true });
    if (webhookUrlProblem(url, o.policy) !== null) {
      return Promise.resolve({ ok: false, error: 'forbidden_address', code: null });
    }
    let plain: string;
    try {
      plain = open(o.key, Buffer.from(secret, 'base64'), webhookContext(m.tenant_id, id));
    } catch {
      return Promise.resolve({ ok: false, error: 'config', code: null });
    }
    const body = webhookBody(m);
    return new Promise<Outcome>((resolve) => {
      const target = new URL(url);
      const req = (target.protocol === 'https:' ? httpsRequest : httpRequest)(
        target,
        {
          method: 'POST',
          agent: false,
          lookup,
          signal: AbortSignal.timeout(o.timeoutMs),
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'content-length': Buffer.byteLength(body),
            'user-agent': 'Nomada-Webhook/1',
            'x-event-id': m.items[0]?.delivery_id ?? '',
            'x-signature': sign(plain, Math.floor(Date.now() / 1000), body),
          },
        },
        (res) => {
          const code = res.statusCode ?? 0;
          resolve(code >= 200 && code < 300 ? { ok: true, code } : { ok: false, error: 'http_status', code });
          res.on('error', () => undefined);
          res.destroy();
        },
      );
      req.on('error', (err: Error & { code?: string }) => {
        resolve({ ok: false, error: reason(err), code: null });
      });
      req.end(body);
    });
  };
}

function reason(err: Error & { code?: string }): string {
  if (err instanceof ForbiddenAddressError) return 'forbidden_address';
  if (err.name === 'AbortError' || err.name === 'TimeoutError' || err.code === 'ETIMEDOUT') return 'timeout';
  if (err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN') return 'dns';
  if (/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO/.test(err.code ?? '')) return 'tls';
  return 'connection';
}
