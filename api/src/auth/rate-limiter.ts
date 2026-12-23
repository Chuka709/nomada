import { Inject, Injectable, Logger } from '@nestjs/common';
import Redis from 'iovalkey';
import { VALKEY } from '../valkey/valkey.module';

export const RATE_WINDOW_S = 10;
/** Нэг түлхүүр 10 секундэд 100 (дунджаар 10/с); байгууллагын бүх түлхүүр нийлээд 2 дахин. */
export const KEY_LIMIT = 100;
export const TENANT_LIMIT = KEY_LIMIT * 2;

export interface RateResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetS: number;
}

@Injectable()
export class RateLimiter {
  readonly #log = new Logger('RateLimiter');
  #warned = false;

  constructor(@Inject(VALKEY) private readonly valkey: Redis) {}

  /** Тогтмол цонхны тоолуур. Valkey ажиллахгүй бол хязгааргүй нэвтрүүлнэ: захиалга хүлээж авахаа зогсоохгүй. */
  async hit(tenantId: string, keyId: string, now = Date.now()): Promise<RateResult | null> {
    const window = Math.floor(now / 1000 / RATE_WINDOW_S);
    const keys = [`rate:{${tenantId}}:key:${keyId}:${String(window)}`, `rate:{${tenantId}}:all:${String(window)}`];
    const pipeline = this.valkey.pipeline();
    for (const k of keys) pipeline.incr(k).expire(k, RATE_WINDOW_S * 2);
    let counts: number[];
    try {
      const r = (await pipeline.exec()) ?? [];
      counts = [r[0], r[2]].map((x) => {
        if (!x || x[0]) throw x?.[0] ?? new Error('хариу алга');
        return Number(x[1]);
      });
      this.#warned = false;
    } catch {
      if (!this.#warned) this.#log.warn('Valkey хариу өгөхгүй: API түлхүүрийн хурдыг хязгаарлахгүй байна');
      this.#warned = true;
      return null;
    }
    const remaining = Math.min(KEY_LIMIT - (counts[0] ?? 0), TENANT_LIMIT - (counts[1] ?? 0));
    return {
      allowed: remaining >= 0,
      limit: KEY_LIMIT,
      remaining: Math.max(remaining, 0),
      resetS: Math.ceil((window + 1) * RATE_WINDOW_S - now / 1000),
    };
  }
}
