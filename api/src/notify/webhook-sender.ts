import { createHmac } from 'node:crypto';
import { guardedPost } from './guarded-post';
import { webhookBody } from './messages';
import { guardedLookup, webhookUrlProblem, type UrlPolicy } from './net-guard';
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

export function webhookSender(o: WebhookOptions): Send {
  const lookup = o.lookup ?? guardedLookup(o.policy);
  return async (m): Promise<Outcome> => {
    const { url, secret, webhook_id: id } = m.target;
    if (!url || !secret || !id) return { ok: false, error: 'config', code: null, permanent: true };
    if (webhookUrlProblem(url, o.policy) !== null) {
      return { ok: false, error: 'forbidden_address', code: null };
    }
    let plain: string;
    try {
      plain = open(o.key, Buffer.from(secret, 'base64'), webhookContext(m.tenant_id, id));
    } catch {
      return { ok: false, error: 'config', code: null };
    }
    const body = webhookBody(m);
    const r = await guardedPost(
      new URL(url),
      {
        'content-type': 'application/json; charset=utf-8',
        'user-agent': 'Nomada-Webhook/1',
        'x-event-id': m.items[0]?.delivery_id ?? '',
        'x-signature': sign(plain, Math.floor(Date.now() / 1000), body),
      },
      Buffer.from(body),
      { lookup, timeoutMs: o.timeoutMs },
    );
    if ('error' in r) return { ok: false, error: r.error, code: null };
    return r.code >= 200 && r.code < 300 ? { ok: true, code: r.code } : { ok: false, error: 'http_status', code: r.code };
  };
}
