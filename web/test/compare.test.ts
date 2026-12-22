import { describe, expect, it } from 'vitest';
import { headAt, MAX_COMPARE, type Pick, timeSpan, togglePick } from '@/track/compare';
import { fitPadding } from '@/track/fit';
import { speedPath, type Track } from '@/track/track-api';

const MIN = 60_000;
const track = (points: [min: number, speed: number][]): Track => ({
  t: Float64Array.from(points, (p) => p[0] * MIN),
  lat: Float64Array.from(points, (p) => 47 + p[0] / 100),
  lon: Float64Array.from(points, () => 106),
  speed: Float32Array.from(points, (p) => p[1]),
  ign: Int8Array.from(points, () => -1),
  length: points.length,
  truncated: false,
});

describe('togglePick', () => {
  it('өнгө машинтайгаа үлдэнэ: хасахад бусдынх солигдохгүй, чөлөөлөгдсөн өнгийг дараагийнх авна', () => {
    let p: readonly Pick[] = [];
    for (const id of ['a', 'b', 'c']) p = togglePick(p, id);
    p = togglePick(p, 'a');
    expect(p).toEqual([
      { id: 'b', slot: 1 },
      { id: 'c', slot: 2 },
    ]);
    expect(togglePick(p, 'd').at(-1)).toEqual({ id: 'd', slot: 0 });
  });
  it('дүүрсэн бол нэмэхгүй, хасаж болно', () => {
    let p: readonly Pick[] = [];
    for (let i = 0; i < MAX_COMPARE; i++) p = togglePick(p, String(i));
    expect(togglePick(p, 'x')).toBe(p);
    expect(togglePick(p, '0')).toHaveLength(MAX_COMPARE - 1);
  });
});

it('timeSpan: бүх замыг хамарна, хоосон замыг тооцохгүй', () => {
  expect(
    timeSpan([
      track([
        [5, 0],
        [9, 0],
      ]),
      track([]),
      track([
        [2, 0],
        [7, 0],
      ]),
    ]),
  ).toEqual({ start: 2 * MIN, end: 9 * MIN });
  expect(timeSpan([track([])])).toBeNull();
});

it('headAt: эхлэхээс өмнө байхгүй; хуучирсан цэгт байрлалтай, хурдгүй', () => {
  const tr = track([
    [10, 40],
    [11, 50],
    [60, 0],
  ]);
  expect(headAt(tr, 9 * MIN)).toBeNull();
  expect(headAt(tr, 10.5 * MIN)?.speed).toBe(40);
  expect(headAt(tr, 30 * MIN)).toMatchObject({ speed: null, lon: 106 });
  expect(headAt(tr, 500 * MIN)?.speed).toBeNull();
});

it('speedPath: нийтлэг хүрээнд зам өөрийн цагтаа байрлана', () => {
  const { d } = speedPath(
    track([
      [50, 60],
      [59, 60],
    ]),
    100,
    10,
    10,
    { start: 0, end: 100 * MIN },
  );
  const high = [...d.matchAll(/L([\d.]+) ([\d.]+)/g)].filter((m) => Number(m[2]) < 10).map((m) => Number(m[1]));
  expect(high).toEqual([55]);
});

it('fitPadding: ямар ч хэмжээнд зургийн дотор зай үлдэнэ', () => {
  for (const [w, h] of [
    [375, 700],
    [664, 720],
    [320, 400],
    [1600, 900],
  ] as const) {
    const p = fitPadding(w, h, 420);
    expect((p.left ?? 0) + (p.right ?? 0)).toBeLessThan(w * 0.8);
    expect((p.top ?? 0) + (p.bottom ?? 0)).toBeLessThan(h * 0.8);
  }
});
