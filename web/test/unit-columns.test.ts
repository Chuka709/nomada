import { beforeEach, describe, expect, it, vi } from 'vitest';
import { columnsOf, saveColumns, savedColumns, shownColumns, type Sort, sortUnits } from '@/units/unit-columns';
import type { FieldDef, UnitRow } from '@/units/units-list';

const NOW = 10_000_000;
const field = (key: string, type: FieldDef['type'] = 'text'): FieldDef => ({
  key,
  label: key,
  type,
  options: null,
  position: 0,
});
const row = (name: string, x: Partial<UnitRow> = {}, rec: Partial<UnitRow['rec']> = {}): UnitRow => ({
  rec: { id: name, name, ...rec },
  status: 'stopped',
  course: 0,
  lastSeen: null,
  haystack: '',
  ...x,
});
const rows = [
  row('А', { status: 'moving', lastSeen: NOW - 5_000 }, { year: 2020, custom_fields: { t: 9 } }),
  row('Б', { status: 'offline', lastSeen: NOW - 7_200_000 }, { custom_fields: { t: 10 } }),
  row('В', { status: 'no_gps', lastSeen: NOW - 40_000 }, { year: 2011 }),
];
const cols = columnsOf([field('t', 'number')]);
const names = (sort: Sort): string =>
  sortUnits(rows, sort, cols, NOW)
    .map((r) => r.rec.name)
    .join('');

describe('эрэмбэ', () => {
  it('анхаарах төлөв эхэнд', () => {
    expect(names({ id: 'status', desc: false })).toBe('БВА');
  });
  it('хоосон нь хоёр чиглэлд сүүлд', () => {
    expect([names({ id: 'year', desc: false }), names({ id: 'year', desc: true })]).toEqual(['ВАБ', 'АВБ']);
    expect([names({ id: 'f:t', desc: false }), names({ id: 'f:t', desc: true })]).toEqual(['АБВ', 'БАВ']);
  });
  it('нэг минутын дотор ирсэн нь нэрээрээ: мөр үсрэхгүй', () => {
    expect([names({ id: 'seen', desc: false }), names({ id: 'seen', desc: true })]).toEqual(['АВБ', 'БАВ']);
  });
  it('нэрээр, байхгүй багана', () => {
    expect([names({ id: 'name', desc: true }), names({ id: 'f:хуучин', desc: true })]).toEqual(['ВБА', 'АБВ']);
  });
});

describe('багана', () => {
  const ids = (c: { id: string }[]) => c.map((x) => x.id);
  it('сонгоогүй бол хоосныг нууна', () => {
    expect(ids(shownColumns(cols, null, rows))).toEqual(['status', 'year', 'f:t', 'seen']);
  });
  it('сонгосон нь хоосон ч гарна, устсан талбар саад болохгүй', () => {
    expect(ids(shownColumns(cols, ['fuel', 'f:хуучин'], rows))).toEqual(['fuel']);
  });
});

describe('хадгалах', () => {
  beforeEach(() => {
    const m = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => m.get(k) ?? null,
        setItem: (k: string, v: string) => m.set(k, v),
        removeItem: (k: string) => m.delete(k),
      },
    });
    return () => {
      vi.unstubAllGlobals();
    };
  });
  it('буцааж уншина, цуцална', () => {
    expect(savedColumns()).toBeNull();
    saveColumns(['year']);
    expect(savedColumns()).toEqual(['year']);
    saveColumns(null);
    expect(savedColumns()).toBeNull();
  });
});
