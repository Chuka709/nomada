import { describe, expect, it } from 'vitest';
import { type FlagDefinition, FLAGS } from '../../src/access/flags';

describe('туршилтын функцийн жагсаалт (ADR-0029)', () => {
  it('түлхүүр давхардахгүй, сангийн хэлбэрт таарна; эзэн, арилгах огноотой, 180 хоногоос хэтрэхгүй', () => {
    const list: readonly FlagDefinition[] = FLAGS;
    expect(new Set(list.map((f) => f.key)).size).toBe(list.length);
    for (const f of list) {
      expect(f.key).toMatch(/^[a-z][a-z0-9_]{1,39}$/);
      expect(f.owner.length, f.key).toBeGreaterThan(0);
      if (f.removeBy === null) continue;
      const days = (Date.parse(f.removeBy) - Date.parse(f.added)) / 86_400_000;
      expect(days, f.key).toBeGreaterThan(0);
      expect(days, f.key).toBeLessThanOrEqual(180);
    }
  });

  it('байнгын тохиргоо зөвхөн хувилбар гаргах цагираг', () => {
    expect(FLAGS.filter((f) => f.removeBy === null).map((f) => f.key)).toEqual(['early_release']);
  });
});
