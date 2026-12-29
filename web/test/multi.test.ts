import { describe, expect, it } from 'vitest';
import { MAX_MULTI, mirrorPicked, parseIds, toggleId, Trail } from '@/multi/multi';
import type { Track } from '@/track/track-api';
import type { UnitState } from '@/units/unit-state';
import { createUnitsStore } from '@/units/units-store';

const id = (n: number): string => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const MIN = 60_000;

describe('сонголт', () => {
  it('буруу, давхардсан ID-г хасаж, хязгаарт тааруулна', () => {
    expect(parseIds(`${id(1)}, ${id(1).toUpperCase()},x,<script>,${id(2)}`)).toEqual([id(1), id(2)]);
    expect(parseIds(Array.from({ length: 20 }, (_, i) => id(i)).join(','))).toHaveLength(MAX_MULTI);
    expect([parseIds(null), parseIds('')]).toEqual([[], []]);
  });
  it('нэмэх, хасах; дүүрсэн бол нэмэхгүй', () => {
    expect(toggleId([id(1)], id(2))).toEqual([id(1), id(2)]);
    expect(toggleId([id(1), id(2)], id(1))).toEqual([id(2)]);
    const full = Array.from({ length: MAX_MULTI }, (_, i) => id(i));
    expect(toggleId(full, id(99))).toBe(full);
  });
});

it('mirrorPicked: зөвхөн сонгосон машин, өөр машины шинэчлэлт мэдэгдэхгүй', () => {
  const state = (n: number, sec: number): UnitState => ({
    unit_id: id(n),
    device_time: new Date(sec * 1000).toISOString(),
    position: { lat: 47.9, lon: 106.9, speed_kmh: 10, course_deg: 0 },
    moving: true,
    connection: { status: 'online' },
  });
  const all = createUnitsStore();
  const some = createUnitsStore();
  all.getState().replaceAll([state(1, 1), state(2, 1)]);
  const stop = mirrorPicked(all, some, [id(1), id(3)]);
  expect([...some.getState().units.keys()]).toEqual([id(1)]);
  let changes = 0;
  some.subscribe(() => (changes += 1));
  all.getState().upsert([state(2, 2)]);
  expect(changes).toBe(0);
  all.getState().upsert([state(1, 2)]);
  all.getState().setInfo([{ id: id(1), name: 'А' }]);
  expect(changes).toBe(2);
  expect(some.getState().info.get(id(1))?.name).toBe('А');
  stop();
  all.getState().upsert([state(1, 3)]);
  expect(changes).toBe(2);
});

describe('Trail', () => {
  const track = (points: [min: number, lon: number][]): Track => ({
    t: Float64Array.from(points, (p) => p[0] * MIN),
    lat: Float64Array.from(points, () => 47),
    lon: Float64Array.from(points, (p) => p[1]),
    speed: Float32Array.from(points, () => 0),
    ign: Int8Array.from(points, () => -1),
    length: points.length,
    truncated: false,
  });
  it('түүх ирэхээс өмнөх шинэ цэг үлдэнэ; хуучин, давтагдсан цэг орохгүй', () => {
    const t = new Trail();
    t.add(12 * MIN, 12, 47);
    t.load(track([[10, 10], [11, 11], [12, 12]])); // prettier-ignore
    t.add(13 * MIN, 13, 47);
    t.add(13 * MIN, 99, 47);
    t.add(5 * MIN, 99, 47);
    expect(t.lines()).toEqual([[[10, 47], [11, 47], [12, 47], [13, 47]]]); // prettier-ignore
  });
  it('5 минутаас урт тасалдлыг холбохгүй, 30 минутаас хуучныг хаяна', () => {
    const t = new Trail();
    t.load(track([[0, 0], [1, 1], [20, 20], [21, 21], [30, 30], [31, 31]])); // prettier-ignore
    expect(t.lines().map((l) => l.map((p) => p[0]))).toEqual([[20, 21], [30, 31]]); // prettier-ignore
  });
});
