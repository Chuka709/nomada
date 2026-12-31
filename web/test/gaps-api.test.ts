import { describe, expect, it, vi } from 'vitest';
import { type Gap, gapText, isExpected, loadGaps } from '../src/network/gaps-api';

const gap = (o: Partial<Gap> = {}): Gap => ({
  unit_id: 'u',
  silent_since: '2026-12-31T00:00:00Z',
  kind: 'usual',
  typical_s: 2400,
  overdue: false,
  ...o,
});

describe('сүлжээний тайлбар', () => {
  it('ердийн, хэтэрсэн, ховор; мэдэгдэхгүйг таахгүй', () => {
    expect(gapText(gap())).toBe('Энэ орчимд сүлжээ ихэвчлэн 40 мин тасардаг');
    expect(gapText(gap({ typical_s: 4500, overdue: true }))).toContain(
      '1 ц 15 мин тасардаг, одоо түүнээс хамаагүй удлаа',
    );
    expect(gapText(gap({ kind: 'unusual', typical_s: null }))).toContain('ховор');
    expect(gapText(gap({ kind: 'unknown', typical_s: null }))).toBeNull();
    expect([gap(), gap({ overdue: true }), gap({ kind: 'unusual' })].map(isExpected)).toEqual([true, false, false]);
  });
  it('нэг хүсэлтэд 10 машин', async () => {
    const f = vi.fn(() => Promise.resolve(Response.json({ data: [gap()] })));
    const ids = Array.from({ length: 12 }, (_, i) => `u${String(i)}`);
    expect(await loadGaps(ids, f as unknown as typeof fetch)).toHaveLength(1);
    const [url] = f.mock.calls[0] as unknown as [string];
    expect(decodeURIComponent(url).split(',')).toHaveLength(10);
  });
});
