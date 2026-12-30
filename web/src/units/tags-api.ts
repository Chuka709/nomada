// Шошгоны санал болгох жагсаалт, олон машинд өгөх. Газрын зураг ачаалахгүйн тулд tags.ts-ээс тусдаа.
import { z } from 'zod';
import { REQUEST_TIMEOUT_MS } from './load-states';
import type { TagCount } from './tags';
import { call } from './unit-form';

const List = z.object({ data: z.array(z.object({ tag: z.string(), units: z.number() })) });
/** Санал болгох шошго. Алдаа бол хоосон: гараар бичиж болсоор. */
export async function loadTags(fetchFn: typeof fetch = fetch): Promise<TagCount[]> {
  try {
    const res = await fetchFn('/api/v1/units/tags', {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      cache: 'no-store',
    });
    const r = List.safeParse(res.ok ? await res.json() : null);
    return r.success ? r.data.data : [];
  } catch {
    return [];
  }
}

export async function updateTags(
  unitIds: readonly string[],
  add: readonly string[],
  remove: readonly string[],
  fetchFn: typeof fetch = fetch,
): Promise<number> {
  const body = JSON.stringify({ unit_ids: unitIds, add, remove });
  const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body };
  const r = z.object({ updated: z.number() }).safeParse(await call('units/tags', init, fetchFn));
  return r.success ? r.data.updated : unitIds.length;
}
