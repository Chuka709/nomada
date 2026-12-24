import { expect, it } from 'vitest';
import { tripId, tripViews } from '../../src/history/trips';
import type { Points } from '../../src/reports/segments';

const T0 = Date.UTC(2026, 11, 1);
const UNIT = '0660172a-6fa8-4fa5-8291-cb1b96b5bf15';
const RULE = { minMinutes: 5, speedKmh: 3 };
/** Минут тутмын цэг: 60 км/ц явах (0.0134° ≈ 1 км) эсвэл зогсох. */
const make = (moves: readonly boolean[], from = 0): Points => {
  const n = moves.length - from;
  const p: Points = { length: n, t: new Float64Array(n), lat: new Float64Array(n), lon: new Float64Array(n), speed: new Float32Array(n), ign: new Int8Array(n).fill(-1) };
  let lon = 106.9;
  moves.forEach((m, k) => {
    if (m) lon += 0.0134;
    const i = k - from;
    if (i < 0) return;
    p.t[i] = T0 + k * 60_000;
    p.lat[i] = 47.9;
    p.lon[i] = lon;
    p.speed[i] = m ? 60 : 0;
  });
  return p;
};
const run = (m: boolean, n: number) => Array.from({ length: n }, () => m);
/** 10 мин зогссон, 20 мин явсан (дундаа 2 мин зогссон), 10 мин зогссон, 5 мин явж байгаа. */
const day = [...run(false, 10), ...run(true, 10), ...run(false, 2), ...run(true, 10), ...run(false, 10), ...run(true, 5)];

it('аялал, зогсолт ээлжилнэ; ирмэгийнх нь нээлттэй', () => {
  const v = tripViews(UNIT, make(day), RULE);
  expect(v.map((x) => [x.kind, x.open_start, x.end_at === null])).toEqual([
    ['stop', true, false],
    ['trip', false, false],
    ['stop', false, false],
    ['trip', false, true],
  ]);
  const [first, trip, , open] = v;
  expect(first).toMatchObject({ distance_km: null, short_stops: null, start_at: new Date(T0).toISOString() });
  expect(trip).toMatchObject({ short_stops: 1, max_speed_kmh: 60, silent_km: 0, start_at: first?.end_at, duration_s: 23 * 60 });
  expect(trip?.distance_km).toBeCloseTo(20, 0);
  expect(open).toMatchObject({ end_position: null, end_at: null, duration_s: 5 * 60 });
});

it('kind шүүнэ, хоосон бол хоосон', () => {
  expect(tripViews(UNIT, make(day), RULE, 'trip').map((x) => x.kind)).toEqual(['trip', 'trip']);
  expect(tripViews(UNIT, make(day), RULE, 'stop').map((x) => x.kind)).toEqual(['stop', 'stop']);
  expect(tripViews(UNIT, make([]), RULE)).toEqual([]);
});

it('цонх шилжсэн ч бүтэн аяллын id, утга хэвээр; зүсэгдсэн нь open_start', () => {
  const whole = tripViews(UNIT, make(day), RULE, 'trip')[0];
  expect(tripViews(UNIT, make(day, 3), RULE, 'trip')[0]).toEqual(whole);
  const cut = tripViews(UNIT, make(day, 15), RULE, 'trip')[0];
  expect(cut?.open_start).toBe(true);
  expect(cut?.id).not.toBe(whole?.id);
});

it('id: UUID, төрөл ба машинаар ялгаатай', () => {
  const id = tripId(UNIT, 'trip', T0);
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(new Set([id, tripId(UNIT, 'stop', T0), tripId(UNIT, 'trip', T0 + 1), tripId('x', 'trip', T0)]).size).toBe(4);
});
