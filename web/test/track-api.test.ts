import { describe, expect, it, vi } from 'vitest';
import {
  loadTrack,
  positionAt,
  presetRange,
  speedBand,
  speedSegments,
  type Track,
  TrackError,
  trackStats,
} from '@/track/track-api';

const urlOf = (input: RequestInfo | URL): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

const pt = (i: number, speed: number | null, ign: boolean | null = true) => ({
  device_time: new Date(Date.UTC(2026, 11, 17, 0, i)).toISOString(),
  position: { lat: 47.9, lon: 106.9 + i * 0.01, speed_kmh: speed },
  ignition: ign,
});

function make(speeds: (number | null)[]): Track {
  const n = speeds.length;
  const tr: Track = {
    t: new Float64Array(n),
    lat: new Float64Array(n),
    lon: new Float64Array(n),
    speed: new Float32Array(n),
    ign: new Int8Array(n),
    length: n,
    truncated: false,
  };
  speeds.forEach((s, i) => {
    tr.t[i] = i * 60_000;
    tr.lat[i] = 47.9;
    tr.lon[i] = 106.9 + i * 0.01;
    tr.speed[i] = s ?? Number.NaN;
  });
  return tr;
}

describe('трек', () => {
  it('loadTrack: cursor-оор бүх хуудсыг татаж багц массив болгоно', async () => {
    const fetchFn = vi.fn<typeof fetch>((input) => {
      const after = new URL(urlOf(input), 'http://x').searchParams.get('after');
      const body =
        after === null
          ? { unit_id: 'u', data: [pt(0, 0), pt(1, 50)], next_cursor: 'c1' }
          : { unit_id: 'u', data: [pt(2, null, null)], next_cursor: null };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    });
    const progress: number[] = [];
    const tr = await loadTrack('u', new Date(0), new Date(1), {
      fetchFn,
      onProgress: (n) => progress.push(n),
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(urlOf(fetchFn.mock.calls[0]?.[0] ?? '')).toContain('/api/v1/units/u/track?');
    expect(urlOf(fetchFn.mock.calls[1]?.[0] ?? '')).toContain('after=c1');
    expect(progress).toEqual([2, 3]);
    expect(tr.length).toBe(3);
    expect(Array.from(tr.ign)).toEqual([1, 1, -1]);
    expect(Number.isNaN(tr.speed[2])).toBe(true);
    expect(tr.truncated).toBe(false);
  });

  it('loadTrack: алдааны тайлбар, 404/503-ийн ойлгомжтой мессеж', async () => {
    const res = (status: number, body: unknown) =>
      vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
    await expect(
      loadTrack('u', new Date(0), new Date(1), { fetchFn: res(400, { detail: 'from < to' }) }),
    ).rejects.toEqual(new TrackError('from < to', 400));
    await expect(loadTrack('u', new Date(0), new Date(1), { fetchFn: res(404, {}) })).rejects.toMatchObject({
      status: 404,
    });
    await expect(loadTrack('u', new Date(0), new Date(1), { fetchFn: res(503, {}) })).rejects.toThrow(/Түүхийн сан/);
  });

  it('presetRange: өнөөдөр/өчигдөр — хөтчийн шөнө дунд', () => {
    const now = new Date(2026, 11, 17, 15, 30);
    expect(presetRange('today', now)).toEqual({ from: new Date(2026, 11, 17), to: now });
    expect(presetRange('yesterday', now)).toEqual({ from: new Date(2026, 11, 16), to: new Date(2026, 11, 17) });
    expect(presetRange('week', now).from.getTime()).toBe(now.getTime() - 7 * 86_400_000);
  });

  it('positionAt: интерполяц, хязгаараас гадна — төгсгөлийн цэг', () => {
    const tr = make([0, 10, 20]);
    expect(positionAt(tr, 30_000)).toMatchObject({ lat: 47.9, i: 0 });
    expect(positionAt(tr, 30_000)?.lon).toBeCloseTo(106.905);
    expect(positionAt(tr, -1)?.i).toBe(0);
    expect(positionAt(tr, 10 ** 9)?.i).toBe(2);
    expect(positionAt(make([]), 0)).toBeNull();
  });

  it('trackStats: зай (≈ 0.75 км / 0.01° 47.9°-д), дээд хурд, хугацаа', () => {
    const s = trackStats(make([0, 50, null, 95]));
    expect(s.distanceKm).toBeCloseTo(3 * 0.746, 1);
    expect(s.maxSpeed).toBe(95);
    expect(s.durationMs).toBe(180_000);
    expect(trackStats(make([null])).maxSpeed).toBeNull();
  });

  it('speedSegments: ангилал солигдох бүрт шинэ шугам, хил дээрх цэг хоёуланд нь', () => {
    expect([speedBand(30), speedBand(60), speedBand(91), speedBand(Number.NaN)]).toEqual([0, 1, 2, -1]);
    const fc = speedSegments(make([0, 30, 40, 70, 100, 100]));
    expect(fc.features.map((f) => [f.properties.band, f.geometry.coordinates.length])).toEqual([
      [0, 3],
      [1, 2],
      [2, 3],
    ]);
    expect(speedSegments(make([10])).features).toEqual([]);
  });
});
