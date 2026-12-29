import { describe, expect, it, vi } from 'vitest';
import { isActive, lastRecompute, outcome, type Recompute, startRecompute } from '@/alerts/recompute-api';

const run = (x: Partial<Recompute> = {}): Recompute => ({
  id: 'r',
  from: '2026-12-01T00:00:00.000Z',
  to: '2026-12-08T00:00:00.000Z',
  status: 'done',
  units_total: 5,
  units_done: 5,
  added: 0,
  removed: 0,
  changed: 0,
  kept: 0,
  error: null,
  ...x,
});

describe('дахин тооцооны дүн', () => {
  it('зөвхөн өөрчлөгдсөн тоог хэлнэ', () => {
    expect(outcome(run({ added: 3, removed: 2, kept: 10 }))).toEqual({
      title: 'Дахин тооцлоо',
      text: 'Анхааруулга: 3 нэмэгдсэн, 2 хасагдсан, 10 хэвээр.',
      bad: false,
    });
    expect(outcome(run({ kept: 4 })).title).toContain('Өөрчлөлт гарсангүй');
    expect(outcome(run()).text).toContain('анхааруулга алга');
  });
  it('зогссон, бүтэлгүйтсэн: анхааруулга өөрчлөгдсөн эсэхийг үнэнээр', () => {
    expect(outcome(run({ status: 'cancelled' })).text).toBe('Анхааруулга өөрчлөгдөөгүй.');
    const bad = outcome(run({ status: 'failed', error: 'rule_changed', added: 1 }));
    expect(bad.bad).toBe(true);
    expect(bad.text).toContain('дүрэм өөрчлөгдсөн');
    expect(bad.text).toContain('1 нэмэгдсэн');
    expect(outcome(run({ status: 'failed', error: 'шинэ код' })).text).toContain('түр саатал');
  });
  it('явагдаж байгаа төлөв', () => {
    expect(
      (['queued', 'running', 'done', 'failed', 'cancelled'] as const).map((s) => isActive(run({ status: s }))),
    ).toEqual([true, true, false, false, false]);
  });
});

it('хүсэлт: хувилбар, хоног; байхгүй бол null', async () => {
  const fetchFn = vi.fn<typeof fetch>(() => Promise.resolve(Response.json(run({ status: 'queued' }), { status: 202 })));
  await startRecompute({ id: 'a b', version: 3 }, 14, fetchFn);
  const [url, init] = fetchFn.mock.calls[0] ?? [];
  expect(url).toBe('/api/v1/alert-rules/a%20b/recompute');
  expect(JSON.parse(init?.body as string)).toEqual({ version: 3, days: 14 });
  expect(await lastRecompute('x', () => Promise.resolve(Response.json({ data: null })))).toBeNull();
});
