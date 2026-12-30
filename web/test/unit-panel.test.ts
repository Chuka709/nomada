import { describe, expect, it, vi } from 'vitest';
import type { Track } from '@/track/track-api';
import { followUnit } from '@/units/follow';
import { daySummary, formatHours, sensorRows } from '@/units/unit-panel';
import type { UnitState } from '@/units/unit-state';
import { createUnitsStore } from '@/units/units-store';

const MIN = 60_000;
function track(points: [min: number, lat: number, speed: number][]): Track {
  return {
    t: Float64Array.from(points, (p) => p[0] * MIN),
    lat: Float64Array.from(points, (p) => p[1]),
    lon: Float64Array.from(points, () => 106.9),
    speed: Float32Array.from(points, (p) => p[2]),
    ign: Int8Array.from(points, () => -1),
    length: points.length,
    truncated: false,
  };
}

describe('daySummary', () => {
  it('явсан хугацаанд 5 мин+ зогсолт орохгүй', () => {
    const d = daySummary(
      track([
        [0, 47.9, 60],
        [1, 47.91, 60],
        [2, 47.92, 0],
        [3, 47.92, 0],
        [12, 47.92, 0],
        [13, 47.93, 60],
      ]),
    );
    expect(d.km).toBeCloseTo(3.34, 1);
    expect(d.drivingMs).toBe(3 * MIN);
  });
  it('хоосон өдөр — тэг', () => {
    expect(daySummary(track([]))).toEqual({ km: 0, drivingMs: 0 });
  });
});

it('sensorRows: зөвхөн танигдсан тоон утга, тогтсон дараалал', () => {
  expect(sensorRows({ io_16: 5, sat: 12, pwr_ext: 28.3, gsm: 'x' })).toEqual([
    { name: 'pwr_ext', label: 'Гадаад тэжээл', value: '28.3 В' },
    { name: 'sat', label: 'Хиймэл дагуул', value: '12' },
  ]);
  // Шууд холбогдсон төхөөрөмж `power`, `battery` гэж нэрлэдэг; `rssi` нь түүхийгээрээ гарахгүй.
  expect(sensorRows({ power: 13.6, battery: 3.98, rssi: 4 })).toEqual([
    { name: 'power', label: 'Гадаад тэжээл', value: '13.6 В' },
    { name: 'battery', label: 'Дотоод батарей', value: '3.98 В' },
  ]);
  // Хүчдэлийн мэдрэгч тохируулсан: түүхий параметр давхардахгүй.
  expect(sensorRows({ sat: 12, pwr_ext: 28.3, pwr_int: 4 }, ['voltage']).map((r) => r.name)).toEqual([
    'pwr_int',
    'sat',
  ]);
});
it('formatHours', () => {
  expect([0, 59 * MIN, 65 * MIN].map(formatHours)).toEqual(['0 мин', '59 мин', '1 ц 05 мин']);
});

describe('followUnit', () => {
  const at = (lon: number, sec: number): UnitState => ({
    unit_id: 'u',
    device_time: new Date(sec * 1000).toISOString(),
    position: { lat: 47.9, lon, speed_kmh: 10, course_deg: 0 },
    moving: true,
    connection: { status: 'online', last_message_at: null },
  });
  it.each([
    [1200, [-208, 0]],
    [375, [0, 154]],
  ])('өргөн %i: байрлал өөрчлөгдөхөд л зөөнө; эхний удаа ойртуулна; чирэхэд зогсоно', (width, offset) => {
    vi.stubGlobal('window', { innerWidth: width });
    const store = createUnitsStore();
    const handlers = new Map<string, () => void>();
    const easeTo = vi.fn();
    const map = {
      easeTo,
      getZoom: () => 5,
      getContainer: () => ({ clientWidth: width, clientHeight: 700 }),
      on: (e: string, cb: () => void) => handlers.set(e, cb),
      off: (e: string) => handlers.delete(e),
    } as unknown as Parameters<typeof followUnit>[0];
    const onStop = vi.fn();
    const stop = followUnit(map, store, 'u', onStop);
    expect(easeTo).not.toHaveBeenCalled(); // байрлал хараахан ирээгүй
    store.getState().upsert([at(106, 1)]);
    store.getState().upsert([at(106, 2)]); // байрнаасаа хөдлөөгүй
    store.getState().upsert([at(107, 3)]);
    expect(easeTo.mock.calls).toEqual([
      [{ center: [106, 47.9], duration: 600, offset, zoom: 14 }],
      [{ center: [107, 47.9], duration: 600, offset }],
    ]);
    handlers.get('dragstart')?.();
    expect(onStop).toHaveBeenCalledOnce();
    stop();
    store.getState().upsert([at(108, 4)]);
    expect(easeTo).toHaveBeenCalledTimes(2);
    expect(handlers.size).toBe(0);
    vi.unstubAllGlobals();
  });
});
