import { describe, expect, it, vi } from 'vitest';
import { distanceM, matchTrack, splitTrack, type TrackRow } from '../../src/history/matched-track';
import type { GpsPoint, MatchResult } from '../../src/routing/map-matcher';
import { decodePolyline, type LonLat } from '../../src/routing/polyline';

const LAT = 47.9;
/** ≈ 10 м (уртрагаар, 47.9°). */
const M10 = 0.000134;
const row = (i: number, extra: Partial<TrackRow> = {}): TrackRow => ({
  t: i * 10_000,
  lat: LAT,
  lon: 106.9 + i * 20 * M10,
  spd: 60,
  ...extra,
});
const rows = (n: number): TrackRow[] => Array.from({ length: n }, (_, i) => row(i));

/** Зам нь LAT + 5 м шугам: оройнууд нь цэгүүдийн дунд. */
const ROAD = LAT + 0.000045;
function onRoad(points: readonly GpsPoint[], change?: (r: MatchResult) => void): MatchResult {
  const first = points[0]?.lon ?? 0;
  const shape: LonLat[] = Array.from({ length: points.length + 1 }, (_, i) => [first + (i - 0.5) * 20 * M10, ROAD]);
  const r: MatchResult = {
    shape,
    edges: [{ begin: 0, end: shape.length - 1 }],
    points: points.map((p) => ({
      lat: ROAD,
      lon: p.lon,
      edge: 0,
      offsetM: 5,
      breaksBefore: false,
      breaksAfter: false,
    })),
  };
  change?.(r);
  return r;
}
const run = (r: readonly TrackRow[], change?: (m: MatchResult) => void) =>
  matchTrack(r, (p) => Promise.resolve(onRoad(p, change)));

describe('зам дээр тааруулах', () => {
  it('бүгд таарсан: нэг хэрчим, замын оройнууд орно, цэг бүр цагтаа', async () => {
    const [p, ...rest] = await run(rows(4));
    expect(rest).toEqual([]);
    expect(p?.matched).toBe(true);
    // 4 GPS цэг + хооронд нь 3 замын орой.
    expect(p?.coordinates).toHaveLength(7);
    expect(p?.points).toEqual([
      { t: 0, index: 0 },
      { t: 10_000, index: 2 },
      { t: 20_000, index: 4 },
      { t: 30_000, index: 6 },
    ]);
    expect(p?.coordinates.every((c) => Math.abs(c[1] - ROAD) < 1e-9)).toBe(true);
  });

  it('замаас 30 м-ээс хол хэсэг GPS-ээрээ үлдэнэ', async () => {
    const pieces = await run(rows(9), (r) => {
      for (const i of [4, 5]) Object.assign(r.points[i] ?? {}, { offsetM: 31 });
    });
    expect(pieces.map((p) => [p.matched, p.points.length])).toEqual([
      [true, 4],
      [false, 4],
      [true, 3],
    ]);
    expect(pieces[1]?.coordinates.map((c) => c[1])).toEqual([LAT, LAT, LAT, LAT]);
  });

  it('хөдөлгүүр зам олоогүй, таараагүй, тасарсан, хэт тойрсон → GPS', async () => {
    const all = await matchTrack(rows(5), () => Promise.resolve(null));
    expect(all.map((p) => [p.matched, p.coordinates.length])).toEqual([[false, 5]]);

    const cut = await run(rows(8), (r) => {
      Object.assign(r.points[3] ?? {}, { breaksAfter: true });
    });
    expect(cut.map((p) => [p.matched, p.points.length])).toEqual([
      [true, 4],
      [false, 2],
      [true, 4],
    ]);

    const detour = await run(rows(8), (r) => {
      const v = r.shape[4];
      if (v) v[1] += 0.05;
    });
    expect(detour.map((p) => p.matched)).toEqual([true, false, true]);
  });

  it('замтай санамсаргүй огтлолцсон хоёр цэгийг тааруулахгүй', async () => {
    const pieces = await run(rows(6), (r) => {
      r.points.forEach((_, i) => {
        if (i !== 2 && i !== 3) r.points[i] = null;
      });
    });
    expect(pieces.map((p) => p.matched)).toEqual([false]);
  });

  it('урт завсар ба хол үсрэлтээр таслана; хөдөлгүүрт хэсэг бүр тусдаа', async () => {
    const r = [...rows(4), ...rows(4).map((x) => ({ ...x, t: x.t + 1_000_000 }))];
    const match = vi.fn((p: readonly GpsPoint[]) => Promise.resolve(onRoad(p)));
    expect(await matchTrack(r, match)).toHaveLength(2);
    expect(match).toHaveBeenCalledTimes(2);
    expect(splitTrack([row(0), row(1, { lon: 107.5 })])).toHaveLength(2);
  });

  it('зогсолт: хэлбэлзлийг хасна, цаг нь нэг байрлалд үлдэнэ, удаан зогсоход зам тасрахгүй', async () => {
    const still = [1, 2, 3].map((k) => row(2, { t: 20_000 + k * 600_000, spd: 0, lat: LAT + k * 0.0001 }));
    const after = [3, 4].map((i) => row(i, { t: i * 10_000 + 1_800_000 }));
    const pieces = await run([row(0), row(1), row(2), ...still, ...after]);
    expect(pieces).toHaveLength(1);
    const idx = pieces[0]?.points.slice(2, 6).map((p) => p.index);
    expect(new Set(idx).size).toBe(1);
    expect(pieces[0]?.points).toHaveLength(8);
  });

  it('ганц цэг, хоосон', async () => {
    const match = vi.fn(() => Promise.resolve(null));
    expect(await matchTrack([], match)).toEqual([]);
    expect(await matchTrack([row(0)], match)).toEqual([
      { matched: false, coordinates: [[106.9, LAT]], points: [{ t: 0, index: 0 }] },
    ]);
    expect(match).not.toHaveBeenCalled();
  });

  it('polyline6 ба зай', () => {
    expect(decodePolyline('_izlhA~rlgdF_{geC~ywl@_kwzCn`{nI')).toEqual([
      [-120.2, 38.5],
      [-120.95, 40.7],
      [-126.453, 43.252],
    ]);
    expect(distanceM({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeCloseTo(111_194, -2);
  });
});
