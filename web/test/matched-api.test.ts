import { describe, expect, it, vi } from 'vitest';
import { joinPieces, loadMatched, type Piece } from '@/track/matched-api';
import { positionAt, speedSegments, type Track } from '@/track/track-api';

const iso = (s: number): string => new Date(s * 1000).toISOString();
/** 10 секунд тутам, хурд 50, 70, 100, 20. */
const gps: Track = {
  t: Float64Array.from([0, 10_000, 20_000, 30_000]),
  lat: Float64Array.from([47.9, 47.9, 47.9, 47.9]),
  lon: Float64Array.from([106.9, 106.91, 106.92, 106.93]),
  speed: Float32Array.from([50, 70, 100, 20]),
  ign: Int8Array.from([1, 1, 1, 0]),
  length: 4,
  truncated: false,
};
const onRoad: Piece = {
  matched: true,
  coordinates: [
    [106.9, 47.901],
    [106.905, 47.901],
    [106.91, 47.901],
    [106.92, 47.901],
  ],
  points: [
    { device_time: iso(0), index: 0 },
    { device_time: iso(10), index: 2 },
    { device_time: iso(20), index: 3 },
  ],
};
const off: Piece = {
  matched: false,
  coordinates: [
    [106.92, 47.9],
    [106.93, 47.9],
  ],
  points: [
    { device_time: iso(20), index: 0 },
    { device_time: iso(30), index: 1 },
  ],
};

describe('зам дээр тааруулсан зураас', () => {
  it('замын оройд цаг хуваарилж, хурдны өнгө GPS-ийн цэгээс, таараагүй хэсэг тасархай', () => {
    const m = joinPieces(gps, [onRoad, off]);
    expect([...m.track.t]).toEqual([0, 5000, 10_000, 20_000, 20_000, 30_000]);
    expect([...m.track.speed]).toEqual([50, 70, 70, 100, 100, 20]);
    expect([...m.offRoad]).toEqual([0, 0, 0, 1, 1]);
    const segs = speedSegments(m.track, m.offRoad).features;
    expect(segs.map((f) => f.properties)).toEqual([
      { band: 1 },
      { band: 2 },
      { band: 2, raw: true },
      { band: 0, raw: true },
    ]);
    // Тоглуулагч замаар явна.
    expect(positionAt(m.track, 5000)).toMatchObject({ lat: 47.901, lon: 106.905 });
  });

  it('зогсолт: нэг оройд олон цаг → байрлал хөдлөхгүй', () => {
    const m = joinPieces(gps, [
      {
        ...onRoad,
        points: [...onRoad.points.slice(0, 2), { device_time: iso(20), index: 2 }, { device_time: iso(30), index: 3 }],
      },
    ]);
    expect(positionAt(m.track, 15_000)).toMatchObject({ lon: 106.91 });
  });

  it('хуудаслана, явцыг мэдээлнэ; 503 → ойлгомжтой алдаа', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [onRoad], next_cursor: 'c' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [off], next_cursor: null })));
    const progress: number[] = [];
    const m = await loadMatched('u', gps, { fetchFn: f, onProgress: (p) => progress.push(p) });
    expect(m.track.length).toBe(6);
    expect(progress.map((p) => Math.round(p * 100))).toEqual([67, 100]);
    expect(f.mock.calls[1]?.[0]).toContain('/track/matched?');
    expect(f.mock.calls[1]?.[0]).toContain('after=c');
    const down = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 503 }));
    await expect(loadMatched('u', gps, { fetchFn: down })).rejects.toMatchObject({ status: 503, message: /Замын/ });
  });
});
