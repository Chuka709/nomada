import { describe, expect, it } from 'vitest';
import { distanceM, etaRange, etaStale, outOfOrder, schedule, sequenceError, stopWindow, waypoints } from '../../src/routes/route-plan';
import { chunks } from '../../src/routing/route-planner';

const at = (h: string): string => `2026-12-24T${h}:00.000Z`;
const loc = (lon: number) => ({ lat: 47.9, lon });
const stop = (lon: number, from: string | null = null) => ({ location: loc(lon), service_s: 600, from });
const leg = (min: number) => ({ meters: 1000, seconds: (min * 60) / 1.2 });

describe('маршрутын тооцоо', () => {
  it('эхлэх газраас: явах цаг ×1.2, цонх нээгдэхийг хүлээнэ, буцах зам дуусах цагт орно', () => {
    const r = {
      start_at: at('01:00'), start: { location: loc(106.8) }, return_to_start: true,
      stops: [stop(106.9), stop(107, at('02:00'))],
    };
    expect(waypoints(r).map((p) => p.lon)).toEqual([106.8, 106.9, 107, 106.8]);
    const plan = schedule(r, { legs: [leg(20), leg(10), leg(30)], path: [[106.8, 47.9], [106.9, 47.9], [107, 47.9]] });
    // Шулуун замын дундах цэг хялбарчлагдана.
    expect(plan.path).toEqual([[106.8, 47.9], [107, 47.9]]);
    expect(plan.stops.map((s) => [s.arrive_at, s.leave_at])).toEqual([
      [at('01:20'), at('01:30')],
      [at('01:40'), at('02:10')],
    ]);
    expect(plan).toMatchObject({ end_at: at('02:40'), distance_m: 3000 });
    expect(plan.drive_s).toBeCloseTo(3600);
  });

  it('эхлэх газаргүй бол эхний цэг дээр start_at-д; ганц цэгт зам хэрэггүй', () => {
    const r = { start_at: at('01:00'), start: null, return_to_start: false, stops: [stop(106.9), stop(107)] };
    const plan = schedule(r, { legs: [leg(10)], path: [] });
    expect(plan.stops.map((s) => s.arrive_at)).toEqual([at('01:00'), at('01:20')]);
    const one = schedule({ ...r, stops: [stop(106.9)] }, { legs: [], path: [] });
    expect(one).toMatchObject({ path: null, distance_m: 0, end_at: at('01:10') });
  });

  it('цонх нь огтлолцол', () => {
    const w = [{ from: at('01:00'), to: null }, { from: at('02:00'), to: at('05:00') }, { from: null, to: at('04:00') }];
    expect(stopWindow(w)).toEqual({ from: at('02:00'), to: at('04:00') });
    expect(stopWindow([])).toEqual({ from: null, to: null });
  });

  it('дараалал: ачих нь өмнөх цэгт, үйлдэл бүр яг нэг удаа', () => {
    const s = (...orders: [string, 'pickup' | 'dropoff'][]) => ({
      service_min: 10, orders: orders.map(([order_id, action]) => ({ order_id, action })),
    });
    const want = new Map([['a', ['pickup', 'dropoff'] as const], ['b', ['dropoff'] as const]]);
    expect(sequenceError([s(['a', 'pickup']), s(['b', 'dropoff'], ['a', 'dropoff'])], want)).toBeNull();
    const bad = [
      [s(['a', 'dropoff']), s(['a', 'pickup'])],
      [s(['a', 'pickup'], ['a', 'dropoff'])],
      [s(['a', 'dropoff'])],
      [s(['b', 'dropoff']), s(['b', 'dropoff'])],
      [s(['b', 'pickup']), s(['b', 'dropoff'])],
    ];
    for (const b of bad) expect(sequenceError(b, want)).not.toBeNull();
  });

  it('олон цэгийг нэг цэгээр давхцуулж хэсэглэнэ', () => {
    const n = (k: number) => Array.from({ length: k }, (_, i) => i);
    expect(chunks(n(3), 3)).toEqual([[0, 1, 2]]);
    expect(chunks(n(4), 3)).toEqual([[0, 1, 2], [2, 3]]);
    expect(chunks(n(5), 3)).toEqual([[0, 1, 2], [2, 3, 4]]);
    expect(chunks(n(1), 3)).toEqual([]);
  });

  it('зай', () => {
    expect(distanceM(loc(106.9), loc(106.9))).toBe(0);
    expect(distanceM({ lat: 47, lon: 106 }, { lat: 48, lon: 106 })).toBeCloseTo(111_195, -1);
  });
});

describe('маршрутын явц', () => {
  const d = (h: string): Date => new Date(at(h));
  it('2 цагаас хол бол нэг цагийн хүрээ', () => {
    expect(etaRange(d('03:00'), d('01:00'))).toBeNull();
    expect(etaRange(d('03:47'), d('01:00'))).toEqual({ from: at('03:30'), to: at('04:30') });
    expect(etaRange(d('03:10'), d('01:00'))).toEqual({ from: at('02:30'), to: at('03:30') });
  });
  it('алдаатай, тооцоогүй, 5 минутаас хуучин бол шинэ биш', () => {
    const now = d('01:05').getTime();
    expect([etaStale(d('01:00'), null, now), etaStale(d('00:59'), null, now), etaStale(null, null, now), etaStale(d('01:05'), 'position', now)]).toEqual([false, true, true, true]);
  });
  it('дараалал: өмнөх нь үлдсэн, эсвэл дараа очсон', () => {
    const s = (h: string | null, open = true) => ({ arrived_at: h === null ? null : d(h), open });
    const order = (...x: ReturnType<typeof s>[]) => x.map((_, i) => outOfOrder(x, i));
    expect(order(s('01:00'), s('02:00'), s(null))).toEqual([false, false, false]);
    expect(order(s(null), s('02:00'))).toEqual([false, true]);
    expect(order(s(null, false), s('02:00'))).toEqual([false, false]);
    expect(order(s('03:00'), s('02:00'))).toEqual([false, true]);
  });
});
