import { describe, expect, it, vi } from 'vitest';
import { countMoment, dayAt, loadMoment, momentLink, parseAt, sameTimeOn, startAt } from '@/moment/moment';
import type { UnitInfo } from '@/units/unit-info';
import type { UnitState } from '@/units/unit-state';

const UB = 'Asia/Ulaanbaatar';
const ms = (s: string): number => Date.parse(s);
const NOW = ms('2026-12-31T09:07:30Z');
const id = (n: number): string => `019b0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const unit = (n: number, over: Partial<UnitState> = {}): UnitState => ({
  unit_id: id(n),
  device_time: '2026-12-31T06:00:00Z',
  position: { lat: 47.9, lon: 106.9, speed_kmh: 0, course_deg: 0 },
  ignition: false,
  moving: false,
  connection: { status: 'online', last_message_at: '2026-12-31T06:00:00Z' },
  ...over,
});

describe('цаг ухраах', () => {
  it('агшин 5 минутын алхамтай, холбоосоор дамжина', () => {
    expect(startAt(NOW)).toBe(ms('2026-12-31T08:05:00Z'));
    const at = ms('2026-12-31T06:05:00Z');
    expect(parseAt(new URL(momentLink(at), 'http://x').searchParams.get('at'))).toBe(at);
    expect(parseAt('2026-12-31T06:07:59Z')).toBe(at);
    for (const bad of [undefined, '', 'x', ['2026-12-31T06:05:00Z'], '1900-01-01T00:00:00Z'])
      expect(parseAt(bad)).toBeNull();
    expect(momentLink(null)).toBe('/map/moment');
  });

  it('өдөр хэрэглэгчийн цагаар эхэлнэ', () => {
    expect(dayAt(ms('2026-12-30T17:00:00Z'), UB)).toEqual({
      date: '2026-12-31',
      from: ms('2026-12-30T16:00:00Z'),
      hours: 24,
    });
  });

  it('өөр өдрийн тэр цаг, ирээдүй рүү гарахгүй', () => {
    const at = ms('2026-12-30T10:00:00Z');
    expect(sameTimeOn('2026-12-29', at, NOW, UB)).toBe(ms('2026-12-29T10:00:00Z'));
    expect(sameTimeOn('2026-12-31', at, NOW, UB)).toBe(ms('2026-12-31T09:05:00Z'));
    expect(sameTimeOn('', at, NOW, UB)).toBeNull();
  });

  it('төлвийн тоо: байршилгүй нь «мэдээлэлгүй», архивласан машин орохгүй', () => {
    const states = [
      unit(1, { moving: true }),
      unit(2, { ignition: true }),
      unit(3, { position: null, connection: { status: 'never_connected' } }),
      unit(4),
    ];
    const info = new Map<string, UnitInfo>([[id(4), { id: id(4), name: 'x', active: false }]]);
    expect(countMoment(states, info)).toEqual({ moving: 1, idle: 1, stopped: 0, no_gps: 0, offline: 0, none: 1 });
  });

  it('бүх хуудсыг уншина; хуучирсан хүсэлт үргэлжлэхгүй', async () => {
    const page = (n: number, next: string | null) =>
      new Response(JSON.stringify({ data: [unit(n)], next_cursor: next }), {
        headers: { 'content-type': 'application/json' },
      });
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(page(1, 'c1')).mockResolvedValueOnce(page(2, null));
    expect((await loadMoment(NOW, () => true, fetchFn)).map((s) => s.unit_id)).toEqual([id(1), id(2)]);
    expect(fetchFn.mock.calls[1]?.[0]).toContain('after=c1');
    const stale = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(page(1, 'c1')));
    let calls = 0;
    await loadMoment(NOW, () => (calls += 1) <= 1, stale);
    expect(stale).toHaveBeenCalledTimes(1);
  });
});
