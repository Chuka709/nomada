import { drivingMs } from '../src/track/format';
import { describe, expect, it, vi } from 'vitest';
import {
  dayOf,
  findStops,
  loadTrack,
  positionAt,
  presetRange,
  speedBand,
  speedPath,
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

  it('findStops: удаан/асаалтгүй цэгүүд, урт цоорхой — зогсолт; богино, хөдөлгөөнтэй — үгүй', () => {
    // Минут тутам: 0–2 явна, 3–9 зогссон (6 мин; 10 нь алс), 10–12 явна, 13 зогсоод 2 цаг цоорхой, 14 тэндээсээ хөдөлнө.
    const tr = make([40, 40, 40, 0, 0, 0, 0, 0, 0, 0, 40, 40, 40, 0, 30]);
    for (let i = 0; i < tr.length; i++) {
      const stopped = (i >= 3 && i <= 9) || i >= 13;
      tr.lon[i] = stopped ? (i <= 9 ? 106.93 : 106.95) : 106.9 + i * 0.01;
    }
    tr.t[14] = (tr.t[13] ?? 0) + 2 * 3600_000;
    const stops = findStops(tr);
    expect(stops.map((s) => [s.i0, s.i1, Math.round((s.end - s.start) / 60_000)])).toEqual([
      [3, 9, 6],
      [13, 14, 120],
    ]);
    // 3 минутын зогсолт — 5 минутаас богино.
    expect(findStops(make([40, 0, 0, 0, 40]))).toEqual([]);
    // 4 мин зогсоод 1 мин хэлбэлзэж (30 км/ц, ойрхон), дахин 4 мин — нэг 9 минутын зогсолт.
    const jitter = make([40, 0, 0, 0, 0, 30, 0, 0, 0, 0, 40]);
    for (let i = 0; i < jitter.length; i++) jitter.lon[i] = i >= 1 && i <= 9 ? 106.93 + (i === 5 ? 0.0005 : 0) : 106.9;
    expect(findStops(jitter).map((s) => [s.i0, s.i1, Math.round((s.end - s.start) / 60_000)])).toEqual([[1, 9, 8]]);
    // Тоормослох мөчийн хурд (5 км/ц) → 7 мин мэдээлэлгүй, 15 м шилжсэн — зогсолт (testdata 6000 ХОҮ, 12/16 14:16).
    const quiet = make([40, 5, 7, 40]);
    quiet.lon[2] = (quiet.lon[1] ?? 0) + 0.0002;
    quiet.t.set([8 * 60_000, 8.5 * 60_000], 2);
    expect(findStops(quiet).map((s) => [s.i0, s.i1])).toEqual([[1, 2]]);
    // 80 км/ц-аар явж байхдаа 11 мин холболт тасарсан (17 км) — зогсолт биш (Wialon үүнийг зогсолт гэдэг).
    const lost = make([80, 80, 80]);
    lost.t[2] = 12 * 60_000;
    lost.lon[2] = (lost.lon[1] ?? 0) + 0.23;
    expect(findStops(lost)).toEqual([]);
    // Хурд мэдэгдэхгүй — зогсолт биш.
    expect(findStops(make(Array.from({ length: 10 }, () => null)))).toEqual([]);
  });

  it('speedPath: хэсэг бүрийн дээд хурд, графикийн дээд хязгаар ≥ 60', () => {
    const { d, max } = speedPath(make([0, 120, 0, 0]), 100, 10, 4);
    expect(max).toBe(120);
    expect(d.startsWith('M0 10')).toBe(true);
    expect(d).toContain('L37.5 0.0');
    expect(speedPath(make([5]), 100, 10).d).toBe('');
  });
});

describe('dayOf', () => {
  const tz = 'Asia/Ulaanbaatar';
  it('өнгөрсөн өдөр бүтнээр, өнөөдөр одоог хүртэл', () => {
    const now = new Date('2026-12-31T06:00:00Z');
    const old = dayOf(Date.parse('2026-12-14T17:30:00Z'), now, tz);
    expect(old.from.toISOString()).toBe('2026-12-14T16:00:00.000Z');
    expect(old.to.toISOString()).toBe('2026-12-15T16:00:00.000Z');
    expect(dayOf(now.getTime(), now, tz).to).toEqual(now);
  });
});

it('явсан хугацаанд зогсолт орохгүй', () => {
  expect(drivingMs({ durationMs: 60_000 }, [{ start: 0, end: 20_000 }])).toBe(40_000);
  expect(drivingMs({ durationMs: 10 }, [{ start: 0, end: 20 }])).toBe(0);
});
