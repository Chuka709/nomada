import { describe, expect, it } from 'vitest';
import { compareRow, percent, previousPeriod } from '../../src/reports/compare';
import { DEFS, type Row, Totals } from '../../src/reports/tables';

const prev = (from: string, to: string): string => { const p = previousPeriod(from, to); return `${p.from}…${p.to}`; };

describe('өмнөх үе', () => {
  it('бүтэн сар өмнөх бүтэн сартай, жил дамнаж ч', () => {
    expect(prev('2026-12-01', '2026-12-31')).toBe('2026-11-01…2026-11-30');
    expect(prev('2027-01-01', '2027-01-31')).toBe('2026-12-01…2026-12-31');
    expect(prev('2027-01-01', '2027-03-31')).toBe('2026-10-01…2026-12-31');
  });
  it('сарын эхэн өмнөх сарын ижил өдрүүдтэй; өмнөх сар богино бол төгсгөлөөр нь', () => {
    expect(prev('2026-12-01', '2026-12-20')).toBe('2026-11-01…2026-11-20');
    expect(prev('2027-03-01', '2027-03-30')).toBe('2027-02-01…2027-02-28');
  });
  it('бусад нь яг өмнөх ижил урттай', () => {
    expect(prev('2026-12-01', '2026-12-01')).toBe('2026-11-30…2026-11-30');
    expect(prev('2026-12-01', '2026-12-07')).toBe('2026-11-24…2026-11-30');
    expect(prev('2026-12-10', '2027-01-05')).toBe('2026-11-13…2026-12-09');
    expect(prev('2026-12-01', '2027-01-05')).toBe('2026-10-26…2026-11-30');
  });
});

describe('харьцуулах мөр', () => {
  const keys = ['km', 'drive', 'trips', 'days'];
  const cell = (r: Row, k: string) => r[keys.indexOf(k)] ?? null;
  const row = (a?: Row, b?: Row): Row => compareRow(['A', null], a, b, cell, (s) => s);
  it('зөрүү, хувь; өмнөх нь 0 бол хувьгүй', () => {
    expect(row([80, 10, 2, 7], [100, 20, 4, 6])).toEqual(['A', null, 80, 100, -20, -20, 10, 20, 2, 4, 7, 6, null]);
    expect(row([5, 1, 1], [0, 0, 0]).slice(2, 6)).toEqual([5, 0, 5, null]);
    expect(percent(3, 0)).toBeNull();
  });
  it('мэдээлэлгүй үед зөрүү гаргахгүй, шалтгааныг бичнэ', () => {
    expect(row([5, 1, 1, 1], [null, null, null, 0])).toEqual(['A', null, 5, null, null, null, 1, null, 1, null, 1, 0, 'Өмнөх үед мэдээлэлгүй']);
    expect(row([null, null, null], [5, 1, 1]).at(-1)).toBe('Энэ үед мэдээлэлгүй');
    expect(row(undefined, undefined).at(-1)).toBe('Хоёр үед мэдээлэлгүй');
  });
  it('нийт дүнгийн хувь нь хувиудын нийлбэр биш', () => {
    const total = new Totals(DEFS.compare);
    total.add(row([80, 0, 1], [100, 0, 1]));
    total.add(row([300, 0, 1], [100, 0, 1]));
    expect(total.row()?.slice(2, 6)).toEqual([380, 200, 180, 90]);
  });
});
