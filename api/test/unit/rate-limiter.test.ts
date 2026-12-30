import { Logger } from '@nestjs/common';
import type Redis from 'iovalkey';
import { expect, it, vi } from 'vitest';
import { HEAVY_KEY_LIMIT, KEY_LIMIT, RATE_WINDOW_S, RateLimiter, TENANT_LIMIT } from '../../src/auth/rate-limiter';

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

/** `counts[i]` — i дэх тоолуурын хариу; Error бол тэр команд алдаатай. */
function valkey(counts: (number | Error)[], keys: string[] = [], ttl: number[] = []): Redis {
  const p = {
    incr: (k: string) => { keys.push(k); return p; },
    expire: (_: string, s: number) => { ttl.push(s); return p; },
    exec: () => Promise.resolve(counts.flatMap((n) => [n instanceof Error ? [n, null] : [null, n], [null, 1]])),
  };
  return { pipeline: () => p } as unknown as Redis;
}
const at = 1_800_000_003_400;

it('Valkey-ийн тоо: хамгийн бага үлдэгдэл шийднэ, хязгаар дээр нэвтэрнэ', async () => {
  const hit = (counts: (number | Error)[], heavy = false) => new RateLimiter(valkey(counts)).hit('t', 'k', heavy, at);
  expect(await hit([1, 1])).toEqual({ allowed: true, limit: KEY_LIMIT, remaining: KEY_LIMIT - 1, resetS: 7 });
  expect(await hit([KEY_LIMIT, 100])).toMatchObject({ allowed: true, remaining: 0 });
  expect(await hit([KEY_LIMIT + 1, 101])).toMatchObject({ allowed: false, remaining: 0 });
  expect(await hit([1, TENANT_LIMIT + 1])).toMatchObject({ allowed: false });
  expect(await hit([1, 1, HEAVY_KEY_LIMIT, 1], true)).toMatchObject({ allowed: true, limit: HEAVY_KEY_LIMIT, remaining: 0 });
  expect(await hit([1, 1, HEAVY_KEY_LIMIT + 1, 1], true)).toMatchObject({ allowed: false });
});

it('тоолуур байгууллага, түлхүүр, цонхоор тусдаа, цонхноос удаан хадгалагдана', async () => {
  const keys: string[] = [];
  const ttl: number[] = [];
  const l = new RateLimiter(valkey([1, 1, 1, 1], keys, ttl));
  await l.hit('t', 'k', true, at);
  const w = String(Math.floor(at / 10_000));
  expect(keys).toEqual([`rate:{t}:key:k:${w}`, `rate:{t}:all:${w}`, `rate:{t}:heavy-key:k:${w}`, `rate:{t}:heavy-all:${w}`]);
  expect(ttl).toEqual(Array(4).fill(RATE_WINDOW_S * 2));
  keys.length = 0;
  await l.hit('t', 'k', false, at);
  expect(keys).toHaveLength(2);
});

it('нэг команд алдаатай, хариу дутуу бол процесс дотроо тоолно; анхааруулга тасалдал бүрд нэг', async () => {
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  const counts: (number | Error)[] = [new Error('OOM'), 5];
  const l = new RateLimiter(valkey(counts));
  expect(await l.hit('t', 'k', false, at)).toMatchObject({ allowed: true, remaining: KEY_LIMIT - 1 });
  counts.splice(0, 2, 1);
  expect(await l.hit('t', 'k', false, at)).toMatchObject({ allowed: true, remaining: KEY_LIMIT - 2 });
  expect(warn).toHaveBeenCalledTimes(1);
  counts.splice(0, 1, 1, 1);
  expect(await l.hit('t', 'k', false, at)).toMatchObject({ remaining: KEY_LIMIT - 1 });
  counts.splice(0, 2);
  await l.hit('t', 'k', false, at);
  expect(warn).toHaveBeenCalledTimes(2);
  warn.mockRestore();
});
