// Мэдрэгчийн тохируулга: schemas/sensors/cases.json, тохиргооны шалгалт, танигдсан параметр (ADR-0025).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { suggest } from '../../src/sensors/presets';
import { calibrate, Formula, latestValue, type Readings, readSensor, type SensorFormula, tidy } from '../../src/sensors/sensor';
import { parseReading } from '../../src/state/latest-sensors';

const file = JSON.parse(readFileSync(join(__dirname, '../../../schemas/sensors/cases.json'), 'utf8')) as {
  cases: { name: string; table: [number, number][]; values: [number, number][] }[];
  readings: { name: string; sensor: SensorFormula; values: [Record<string, unknown>, number, boolean | null, number | null | 'absent'][] }[];
};

describe('calibrate: schemas/sensors/cases.json', () => {
  it.each(file.cases)('$name', ({ table, values }) => {
    const points = table.map(([x, y]) => ({ x, y }));
    expect(values.map(([x]) => [x, calibrate(points, x)])).toEqual(values);
  });
  it('хөвөгч таслалын сүүл гарахгүй', () => {
    expect(tidy(0.1 + 0.2)).toBe(0.3);
    expect(tidy(226_651.647)).toBe(226_651.647);
  });
});

describe('readSensor: schemas/sensors/cases.json', () => {
  it.each(file.readings)('$name', ({ sensor, values }) => {
    const read = (params: Record<string, unknown>) => (p: string) => (typeof params[p] === 'number' ? params[p] : undefined);
    expect(values.map(([params, ms, ign]) => readSensor(sensor, read(params), ms, ign) ?? null)).toEqual(
      values.map(([, , , v]) => (v === 'absent' ? null : v)),
    );
    expect(values.map(([params, ms, ign]) => readSensor(sensor, read(params), ms, ign) === undefined)).toEqual(
      values.map(([, , , v]) => v === 'absent'),
    );
  });
});

describe('тохиргооны шалгалт', () => {
  const message = (cals: unknown) => Formula.calibrations.safeParse(cals).error?.issues[0]?.message ?? 'ok';
  it('хүснэгт: эрэмбэлнэ; ганц, давхардсан, буцсан цэгийг хүлээж авахгүй', () => {
    expect(Formula.calibrations.parse([{ table: [{ x: 5, y: 9 }, { x: 1, y: 2 }] }])[0]?.table.map((p) => p.x)).toEqual([1, 5]);
    expect(message([{ table: [{ x: 1, y: 2 }] }])).toContain('2 цэг');
    expect(message([{ table: [{ x: 1, y: 2 }, { x: 1, y: 3 }] }])).toContain('ижил x');
    expect(message([{ table: [{ x: 0, y: 0 }, { x: 1, y: 50 }, { x: 2, y: 5 }] }])).toContain('зөвхөн өсөх');
    expect(message([{ table: [{ x: 0, y: 5 }, { x: 1, y: 5 }, { x: 2, y: 1 }] }])).toBe('ok');
    expect(message([{ valid_min: 5, valid_max: 5 }])).toContain('valid_min');
  });
  it('хугацаа: эхнийх нь огноогүй, дараагийнх нь өсөхөөр', () => {
    expect(message([{}, { valid_from: '2026-12-01T00:00:00Z' }, { valid_from: '2026-12-02T00:00:00Z' }])).toBe('ok');
    expect(message([{ valid_from: '2026-12-01T00:00:00Z' }])).toContain('эхний мөр');
    expect(message([{}, {}])).toContain('эхний мөр');
    // Өөр бүсээр бичсэн ижил мөч.
    expect(message([{}, { valid_from: '2026-12-01T08:00:00+08:00' }, { valid_from: '2026-12-01T00:00:00Z' }])).toContain('өсөх');
  });
  it('эх параметр: үржүүлэгч 0, давхардал, 5-аас олон', () => {
    const ok = (v: unknown) => Formula.sources.safeParse(v).success;
    expect(ok([{ param: 'power' }])).toBe(true);
    expect([[], [{ param: 'a', factor: 0 }], [{ param: 'a' }, { param: 'a' }], 'abcdef'.split('').map((param) => ({ param }))].map(ok)).toEqual([
      false, false, false, false,
    ]);
  });
});

it('санал: зөвхөн ирсэн параметртэй нь, ирсэн нэрсээр', () => {
  expect(suggest(new Set(['io_66', 'pwr_ext', 'speed']))).toEqual([
    { name: 'Тэжээлийн хүчдэл', kind: 'voltage', unit: 'В', sources: [{ param: 'pwr_ext', factor: 1 }, { param: 'io_66', factor: 0.001 }] },
  ]);
  expect(suggest(new Set(['gsm']))).toEqual([]);
});

describe('latestValue: самбарт гарах сүүлийн утга', () => {
  const at = (ms: number, value: number) => ({ ms, value });
  const last = (got: Record<string, Partial<Readings>>, over: Partial<Parameters<typeof latestValue>[0]> = {}, known = true) =>
    latestValue(
      {
        sources: [{ param: 'a', factor: 0.001 }, { param: 'b', factor: 1 }],
        only_ignition_on: false,
        calibrations: [{ valid_from: null, valid_min: null, valid_max: null, table: [] }],
        ...over,
      },
      (p) => (got[p] ? { on: null, off: null, ...got[p] } : undefined),
      known,
    );
  it('сүүлд ирсэн эх параметр; зэрэг бол дээрх нь; ирээгүй бол null', () => {
    expect(last({ a: { on: at(10, 27_960) } })).toEqual({ ms: 10, value: 27.96 });
    expect(last({ a: { on: at(10, 1000) }, b: { on: at(20, 5) } })).toEqual({ ms: 20, value: 5 });
    expect(last({ a: { on: at(20, 1000) }, b: { on: at(20, 5) } })).toEqual({ ms: 20, value: 1 });
    expect(last({ c: { on: at(10, 1) } })).toBeNull();
  });
  it('унтраалттай үеийн 0: зөвхөн «асаалттай үед» мэдрэгчид хасна; асаалтын утасгүй машинд хасахгүй', () => {
    const got = { b: { on: at(10, 42), off: at(20, 0) } };
    expect(last(got)).toEqual({ ms: 20, value: 0 });
    expect(last(got, { only_ignition_on: true })).toEqual({ ms: 10, value: 42 });
    expect(last(got, { only_ignition_on: true }, false)).toEqual({ ms: 20, value: 0 });
  });
  it('хүрээнээс гадуур бол утгагүй ч цагтай; тохируулгыг хэмжсэн цагаар сонгоно', () => {
    const T = Date.parse('2026-12-01T00:00:00Z');
    const calibrations = [
      { valid_from: null, valid_min: 0, valid_max: 10, table: [{ x: 0, y: 0 }, { x: 10, y: 100 }] },
      { valid_from: '2026-12-01T00:00:00Z', valid_min: 1, valid_max: null, table: [{ x: 0, y: 0 }, { x: 10, y: 400 }] },
    ];
    expect(last({ b: { on: at(T - 1, 5) } }, { calibrations })?.value).toBe(50);
    expect(last({ b: { on: at(T, 5) } }, { calibrations })?.value).toBe(200);
    expect(last({ b: { on: at(T - 1, 11) } }, { calibrations })).toEqual({ ms: T - 1, value: null });
    expect(last({ b: { on: at(T, 0.5) } }, { calibrations })).toEqual({ ms: T, value: null });
  });
  it('parseReading: stream-ийн формат', () => {
    expect(parseReading('1766000000000:-3.5')).toEqual({ ms: 1_766_000_000_000, value: -3.5 });
    expect(parseReading('5:1.0E7')).toEqual({ ms: 5, value: 10_000_000 });
    expect([null, '', '5', '5:', 'x:1', '5:NaN'].map(parseReading)).toEqual([null, null, null, null, null, null]);
  });
});
