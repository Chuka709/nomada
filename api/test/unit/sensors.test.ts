// Мэдрэгчийн тохируулга: schemas/sensors/cases.json, тохиргооны шалгалт, танигдсан параметр (ADR-0025).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { suggest } from '../../src/sensors/presets';
import { calibrate, Formula, tidy } from '../../src/sensors/sensor';

const file = JSON.parse(readFileSync(join(__dirname, '../../../schemas/sensors/cases.json'), 'utf8')) as {
  cases: { name: string; table: [number, number][]; values: [number, number][] }[];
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
