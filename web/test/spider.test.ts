import { describe, expect, it } from 'vitest';
import { CIRCLE_MAX, SPIDER_MAX, spiderOffsets } from '@/units/spider';

const dist = (a: [number, number], b: [number, number]): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

describe('нэг цэг дээрх машинуудыг дэлгэх', () => {
  it('0 → хоосон; тоо таарна', () => {
    expect(spiderOffsets(0)).toEqual([]);
    for (const n of [1, 2, CIRCLE_MAX, CIRCLE_MAX + 1, SPIDER_MAX]) expect(spiderOffsets(n)).toHaveLength(n);
  });

  it('эхнийх нь төвийн дээр (y сөрөг)', () => {
    const [first] = spiderOffsets(3);
    expect(first?.[0]).toBeCloseTo(0);
    expect(first?.[1]).toBeLessThan(0);
  });

  it('тэмдэгнүүд давхцахгүй, төвөөс хол (тойрог ба спираль)', () => {
    for (const n of [2, 5, CIRCLE_MAX, CIRCLE_MAX + 1, 20, SPIDER_MAX]) {
      const pts = spiderOffsets(n);
      for (const p of pts) expect(Math.hypot(p[0], p[1]), `n=${String(n)}`).toBeGreaterThanOrEqual(30);
      for (let i = 0; i < pts.length; i += 1) {
        for (let j = i + 1; j < pts.length; j += 1) {
          expect(
            dist(pts[i] as [number, number], pts[j] as [number, number]),
            `n=${String(n)} ${String(i)}-${String(j)}`,
          ).toBeGreaterThan(24);
        }
      }
    }
  });
});
