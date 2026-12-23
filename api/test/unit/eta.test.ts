import { describe, expect, it } from 'vitest';
import { driveFactor, estimate, etaPoints, type EtaStop, type TripSample, tripSamples } from '../../src/dispatch/eta';
import type { Points } from '../../src/reports/segments';

const NOW = Date.parse('2026-12-24T01:00:00Z');
const at = (min: number): string => new Date(NOW + min * 60_000).toISOString();
const stop = (id: string, more: Partial<EtaStop> = {}): EtaStop => ({
  id, lat: 47.9, lon: 106.9, service_s: 600, arrived_at: null, departed_at: null, open: true, from: null, to: null, ...more,
});
const leg = (min: number) => ({ meters: 1000, seconds: min * 60 });
const run = (stops: EtaStop[], legs: number[], back = false, factor = 1) =>
  estimate({ stops, back: back ? { lat: 47.8, lon: 106.8 } : null }, legs.map(leg), factor, NOW);

describe('ирэх цаг', () => {
  it('үлдсэн цэгүүд, зогсох хугацаа, засвар, буцах зам', () => {
    const r = run([stop('a'), stop('b', { to: at(40) })], [10, 10, 30], true, 1.5);
    expect(r.stops).toEqual([
      { id: 'a', arrive_at: at(15), to: null, late: false },
      { id: 'b', arrive_at: at(40), to: at(40), late: false },
    ]);
    expect(r.end_at).toBe(at(95));
  });

  it('ирсэн, явсан, хүн дуусгасан цэгийг алгасна', () => {
    const stops = [
      stop('left', { arrived_at: at(-60), departed_at: at(-40) }), stop('closed', { open: false }), stop('next', { to: at(4) }),
    ];
    expect(etaPoints({ stops, back: null }, { lat: 1, lon: 2 })).toHaveLength(2);
    expect(run(stops, [5]).stops).toEqual([{ id: 'next', arrive_at: at(5), to: at(4), late: true }]);
  });

  it('зогсож буй цэгтээ ажлаа дуустал; удсан бол одооноос; цонх нээгдэхийг хүлээнэ', () => {
    const next = (here: Partial<EtaStop>) => run([stop('here', here), stop('n')], [5]).stops[0]?.arrive_at;
    expect(next({ arrived_at: at(-4) })).toBe(at(11));
    expect(next({ arrived_at: at(-30) })).toBe(at(5));
    expect(next({ arrived_at: at(-30), from: at(10) })).toBe(at(25));
    expect(next({ arrived_at: at(-4), open: false })).toBe(at(5));
    expect(run([stop('a', { from: at(60) }), stop('b')], [5, 5]).stops[1]?.arrive_at).toBe(at(75));
  });

  it('үлдсэн цэггүй бол дуусах цаг нь одоо', () => {
    expect(run([stop('a', { arrived_at: at(-60), departed_at: at(-10) })], [])).toEqual({ end_at: at(0), stops: [] });
  });
});

describe('хурдны засвар', () => {
  const pair = (ratio: number, km = 10) => ({
    trip: { from: { lat: 0, lon: 0 }, to: { lat: 0, lon: 0 }, km, seconds: 600 * ratio } satisfies TripSample,
    road: { meters: 10_000, seconds: 600 },
  });
  it('медиан, хязгаар, цөөн аялал, өөр замаар явсан нь', () => {
    const ten = [1.1, 1.2, 1.3, 1.4, 1.5, 1.3, 1.3, 1.3, 9, 1.35].map((r) => pair(r));
    expect(driveFactor(ten)).toEqual({ factor: 1.3, trips: 10 });
    expect(driveFactor(ten.slice(1))).toEqual({ factor: 1.2, trips: 9 });
    expect(driveFactor([...ten.slice(1), pair(1, 15)])).toEqual({ factor: 1.2, trips: 9 });
    expect(driveFactor(ten.map(() => pair(3))).factor).toBe(1.6);
    expect(driveFactor(ten.map(() => pair(0.5))).factor).toBe(1);
  });

  it('зөвхөн бүрэн аялал: хоёр зогсолтын дунд', () => {
    // 10 мин зогсоод 10 мин явна, 3 удаа; 30 сек тутам.
    const rows: [number, number][] = [];
    let lon = 106;
    for (let i = 0; i < 120; i++) {
      const moving = Math.floor(i / 20) % 2 === 1;
      if (moving) lon += 0.01;
      rows.push([lon, moving ? 45 : 0]);
    }
    const p: Points = {
      length: rows.length, t: Float64Array.from(rows, (_, i) => i * 30_000), lat: new Float64Array(rows.length).fill(47.9),
      lon: Float64Array.from(rows, (r) => r[0]), speed: Float32Array.from(rows, (r) => r[1]), ign: new Int8Array(rows.length).fill(-1),
    };
    const s = tripSamples(p);
    expect(s).toHaveLength(2); // сүүлийн аялал дуусаагүй
    expect(s[0]?.from.lon).toBeGreaterThan(s[1]?.from.lon ?? 0);
    expect(s[0]?.km).toBeGreaterThan(10);
  });
});
