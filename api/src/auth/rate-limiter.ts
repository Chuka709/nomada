import { Inject, Injectable, Logger } from '@nestjs/common';
import Redis from 'iovalkey';
import { VALKEY } from '../valkey/valkey.module';

export const RATE_WINDOW_S = 10;
/** Нэг түлхүүр 10 секундэд 100 (дунджаар 10/с); байгууллагын бүх түлхүүр нийлээд 2 дахин. */
export const KEY_LIMIT = 100;
export const TENANT_LIMIT = KEY_LIMIT * 2;
/** Хүнд хүсэлт (замын түүх) дээрхээс гадна: түлхүүрт 20, байгууллагад 40. ClickHouse-ийг нэг харилцагч дүүргэхгүй. */
export const HEAVY_KEY_LIMIT = 20;
export const HEAVY_TENANT_LIMIT = HEAVY_KEY_LIMIT * 2;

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
  /** Valkey унасан үеийн нөөц тоолуур: зөвхөн одоогийн цонх, энэ процессынх. */
  #local = { window: 0, counts: new Map<string, number>() };

  constructor(@Inject(VALKEY) private readonly valkey: Redis) {}

  /** Тогтмол цонхны тоолуур. Valkey ажиллахгүй бол процесс бүр өөрөө тоолно: захиалга ч зогсохгүй, ClickHouse ч дарагдахгүй. */
  async hit(tenantId: string, keyId: string, heavy = false, now = Date.now()): Promise<RateResult> {
    const window = Math.floor(now / 1000 / RATE_WINDOW_S);
    const counters = [
      { key: `rate:{${tenantId}}:key:${keyId}:${String(window)}`, max: KEY_LIMIT },
      { key: `rate:{${tenantId}}:all:${String(window)}`, max: TENANT_LIMIT },
      ...(heavy
        ? [
            { key: `rate:{${tenantId}}:heavy-key:${keyId}:${String(window)}`, max: HEAVY_KEY_LIMIT },
            { key: `rate:{${tenantId}}:heavy-all:${String(window)}`, max: HEAVY_TENANT_LIMIT },
          ]
        : []),
    ];
    const pipeline = this.valkey.pipeline();
    for (const { key } of counters) pipeline.incr(key).expire(key, RATE_WINDOW_S * 2);
    let remaining: number;
    try {
      const r = (await pipeline.exec()) ?? [];
      const left = counters.map(({ max }, i) => {
        const x = r[i * 2];
        if (!x || x[0]) throw x?.[0] ?? new Error('хариу алга');
        return max - Number(x[1]);
      });
      remaining = Math.min(...left);
      this.#warned = false;
    } catch {
      if (!this.#warned) this.#log.warn('Valkey хариу өгөхгүй: API түлхүүрийн хурдыг процесс дотроо тоолж байна');
      this.#warned = true;
      if (this.#local.window !== window) this.#local = { window, counts: new Map() };
      const { counts } = this.#local;
      const left = counters.map(({ key, max }) => {
        const n = (counts.get(key) ?? 0) + 1;
        counts.set(key, n);
        return max - n;
      });
      remaining = Math.min(...left);
    }
    return {
      allowed: remaining >= 0,
      limit: heavy ? HEAVY_KEY_LIMIT : KEY_LIMIT,
      remaining: Math.max(remaining, 0),
      resetS: Math.ceil((window + 1) * RATE_WINDOW_S - now / 1000),
    };
  }
}
