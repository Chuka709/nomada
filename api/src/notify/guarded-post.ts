import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import { ForbiddenAddressError } from './net-guard';

export type PostResult = { code: number; retryAfter: string | undefined } | { error: string };

/**
 * Хэрэглэгчээс ирсэн хаяг руу POST. Redirect дагахгүй (3xx — код нь буцна), хариуны биеийг уншихгүй, холболт дахин
 * ашиглахгүй: хаягийг удаа бүр шалгана. Алдаа шиддэггүй.
 */
export function guardedPost(
  target: URL,
  headers: Record<string, string | number>,
  body: Buffer,
  o: { lookup: LookupFunction; timeoutMs: number },
): Promise<PostResult> {
  return new Promise((resolve) => {
    const req = (target.protocol === 'https:' ? httpsRequest : httpRequest)(
      target,
      {
        method: 'POST',
        agent: false,
        lookup: o.lookup,
        signal: AbortSignal.timeout(o.timeoutMs),
        headers: { ...headers, 'content-length': body.length },
      },
      (res) => {
        resolve({ code: res.statusCode ?? 0, retryAfter: res.headers['retry-after'] });
        res.on('error', () => undefined);
        res.destroy();
      },
    );
    req.on('error', (err: Error & { code?: string }) => {
      resolve({ error: reason(err) });
    });
    req.end(body);
  });
}

function reason(err: Error & { code?: string }): string {
  if (err instanceof ForbiddenAddressError) return 'forbidden_address';
  if (err.name === 'AbortError' || err.name === 'TimeoutError' || err.code === 'ETIMEDOUT') return 'timeout';
  if (err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN') return 'dns';
  if (/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO/.test(err.code ?? '')) return 'tls';
  return 'connection';
}
