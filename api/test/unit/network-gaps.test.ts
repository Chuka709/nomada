// Сүлжээгүй бүсийн тайлбарын дүрэм (ADR-0051).
import { describe, expect, it } from 'vitest';
import { explain, mergeLosses } from '../../src/state/network-gaps.controller';

const MIN = 60_000;
const p = (o: object = {}) => ({ passes: 4, losses: 3, durations: [30 * MIN, 40 * MIN, 50 * MIN], silentMs: 20 * MIN, ...o });

describe('explain', () => {
  it('ердийн, ховор, мэдэгдэхгүй', () => {
    expect(explain(p())).toMatchObject({ kind: 'usual', typical_s: 2400, longest_s: 3000, overdue: false });
    expect(explain(p({ passes: 100 }))).toMatchObject({ kind: 'unusual', typical_s: null });
    expect(explain(p({ passes: 2, losses: 0, durations: [] })).kind).toBe('unknown');
    expect(explain(p({ passes: 3, losses: 0, durations: [] })).kind).toBe('unusual');
    // Тасарсан ч хэзээ сэргэсэн нь мэдэгдэхгүй: хугацаа зохиохгүй.
    expect(explain(p({ passes: 5, losses: 4, durations: [] })).kind).toBe('unknown');
    // Ганц тохиолдол «ихэвчлэн» биш.
    expect(explain(p({ passes: 1, losses: 1, durations: [40 * MIN] })).kind).toBe('unknown');
    expect(explain(p({ passes: 2, losses: 2, durations: [40 * MIN] })).kind).toBe('usual');
  });
  it('хугацаа хэтэрсэн: хамгийн удаанаас 1.5 дахин, дор хаяж 15 минут', () => {
    expect(explain(p({ silentMs: 75 * MIN })).overdue).toBe(false);
    expect(explain(p({ silentMs: 76 * MIN })).overdue).toBe(true);
    expect(explain(p({ durations: [4 * MIN], silentMs: 19 * MIN })).overdue).toBe(false);
    expect(explain(p({ durations: [4 * MIN], silentMs: 20 * MIN })).overdue).toBe(true);
  });
});
it('mergeLosses: анивчсаныг нэгтгэж, богиныг хаяна, машиныг хольдоггүй', () => {
  const x = (unit: string, from: number, to: number) => ({ unit, from: from * MIN, to: to * MIN });
  expect(mergeLosses([x('a', 10, 40), x('a', 0, 8), x('b', 9, 10), x('b', 100, 103)])).toEqual([3 * MIN, 40 * MIN]);
});
