import { describe, expect, it } from 'vitest';
import { filterSide, type SideQuery, sideUnits, visibleRange } from '@/units/sidebar';
import type { UnitInfo } from '@/units/unit-info';
import type { UnitState } from '@/units/unit-state';
import { splitPinned } from '@/units/units-layer';

const info = (id: string, name: string, more: Partial<UnitInfo> = {}): UnitInfo => ({ id, name, ...more });
const state = (id: string, status: 'online' | 'offline' | 'never_connected', moving = false): UnitState => ({
  unit_id: id,
  device_time: null,
  position: null,
  moving,
  connection: { status },
});
const units = sideUnits([
  info('d', 'Машин 10', { group_ids: ['child'], tags: ['Уурхай'] }),
  info('a', 'Машин 2', { plate_number: '1234 УБА', group_ids: ['other'] }),
  info('b', 'Кран'),
  info('x', 'Архив', { active: false }),
  info('c', 'Шинэ', { group_ids: ['child', 'other'] }),
]);
const states = new Map(
  [state('a', 'online', true), state('b', 'online'), state('c', 'never_connected'), state('d', 'offline')].map((s) => [
    s.unit_id,
    s,
  ]),
);
const run = (q: Partial<SideQuery> = {}) => {
  const r = filterSide(units, states, { text: '', groups: null, tag: '', status: 'all', ...q });
  return { ids: r.rows.map((x) => x.info.id).join(''), counts: r.counts };
};

describe('filterSide', () => {
  it('нэрээр, тоог тоогоор эрэмбэлнэ; архивласан машин орохгүй', () => {
    expect(run().ids).toBe('badc');
  });
  it('төлөв: огт холбогдоогүй нь холболтгүйд; тоо төлөв сонгоход өөрчлөгдөхгүй', () => {
    const counts = { all: 4, moving: 1, idle: 0, stopped: 1, no_gps: 0, offline: 2 };
    expect(run({ status: 'offline' })).toEqual({ ids: 'dc', counts });
    expect(run({ status: 'moving' })).toEqual({ ids: 'a', counts });
  });
  it('хайлт: зай, том жижиг үсэг хамаагүй, дугаараар; тоо хайлтыг дагана', () => {
    expect(run({ text: ' 1234уба ' })).toEqual({
      ids: 'a',
      counts: { all: 1, moving: 1, idle: 0, stopped: 0, no_gps: 0, offline: 0 },
    });
    expect(run({ text: 'машин1' }).ids).toBe('d');
  });
  it('бүлэг: бүлэггүй машин хасагдана', () => {
    expect(run({ groups: new Set(['parent', 'child']) }).ids).toBe('dc');
  });
  it('шошгоор шүүх, хайх', () => {
    expect(run({ tag: 'уурхай' }).ids).toBe('d');
    expect(run({ text: 'уурх' }).ids).toBe('d');
  });
});

it('visibleRange: зөвхөн харагдах мөр, хязгаараас гарахгүй', () => {
  expect(visibleRange(0, 480, 48, 20_000)).toEqual([0, 18]);
  expect(visibleRange(48_000, 480, 48, 20_000)).toEqual([992, 1018]);
  expect(visibleRange(48_000, 480, 48, 5)).toEqual([0, 5]);
});

it('splitPinned: шүүлтэд ороогүй ч сонгосон машин харагдана', () => {
  const fc = { features: ['a', 'b', 'c'].map((id) => ({ properties: { id } })) };
  const r = splitPinned(fc, 'c', new Set(['a']));
  expect(r.rest.features.map((f) => f.properties.id)).toEqual(['a']);
  expect(r.pinnedFc.features.map((f) => f.properties.id)).toEqual(['c']);
});
