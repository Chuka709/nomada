import type Redis from 'iovalkey';
import { expect, it } from 'vitest';
import { HEAVY_KEY_LIMIT, KEY_LIMIT, RateLimiter, TENANT_LIMIT } from '../../src/auth/rate-limiter';

const down = { pipeline: () => {
  const p = { incr: () => p, expire: () => p, exec: () => Promise.reject(new Error('унтарсан')) };
  return p;
} } as unknown as Redis;

it('Valkey унасан үед процесс дотроо тоолно: түлхүүр, байгууллага, хүнд хүсэлт; дараагийн цонхонд шинээр', async () => {
  const l = new RateLimiter(down);
  const now = 1_800_000_000_000;
  const hits = async (n: number, key: string, heavy = false, at = now) => {
    let ok = 0;
    for (let i = 0; i < n; i += 1) if ((await l.hit('t', key, heavy, at)).allowed) ok += 1;
    return ok;
  };
  expect(await hits(HEAVY_KEY_LIMIT + 5, 'a', true)).toBe(HEAVY_KEY_LIMIT);
  expect(await hits(KEY_LIMIT, 'a')).toBe(KEY_LIMIT - HEAVY_KEY_LIMIT - 5);
  expect(await hits(TENANT_LIMIT, 'b')).toBe(TENANT_LIMIT - KEY_LIMIT - HEAVY_KEY_LIMIT - 5);
  expect(await hits(1, 'a', true, now + 10_000)).toBe(1);
});
