import { describe, expect, it } from 'vitest';
import type { UnitState } from '@/units/unit-state';
import {
  buildRows,
  countByStatus,
  type FieldDef,
  filterRows,
  formatAge,
  formatCustom,
  sortRows,
  type UnitRecord,
} from '@/units/units-list';

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = Date.parse('2026-12-17T08:00:00Z');

const records: UnitRecord[] = [
  {
    id: id(1),
    name: 'Машин 10',
    plate_number: '1234 УБА',
    make: 'Toyota',
    model: 'Prius',
    tags: ['Уурхай'],
    custom_fields: { company: 'Медиум Тээвэр' },
  },
  { id: id(2), name: 'Машин 2', plate_number: '5521УНА' },
  { id: id(3), name: 'Экскаватор', make: 'Komatsu' },
  { id: id(4), name: 'Шинэ', plate_number: null },
];
const state = (n: number, over: Partial<UnitState>): UnitState => ({
  unit_id: id(n),
  device_time: '2026-12-17T07:58:00Z',
  position: { lat: 47.9, lon: 106.9, speed_kmh: 40, course_deg: 90 },
  moving: true,
  connection: { status: 'online', last_message_at: '2026-12-17T07:59:00Z' },
  ...over,
});
const states: UnitState[] = [
  state(1, {}),
  state(2, { moving: false }),
  state(3, { connection: { status: 'offline', last_message_at: '2026-12-14T08:00:00Z' } }),
  state(4, { position: null, device_time: null, connection: { status: 'never_connected', last_message_at: null } }),
];

describe('машинуудын жагсаалт', () => {
  const rows = sortRows(buildRows(records, states));

  it('шошгоор шүүх, хайх', () => {
    const names = (q: string, tag?: string) => filterRows(rows, q, 'all', tag).map((r) => r.rec.name);
    expect(names('', 'уурхай')).toEqual(['Машин 10']);
    expect(names('уурх')).toEqual(['Машин 10']);
    expect(names('экск', 'уурхай')).toEqual([]);
  });

  it('төлөв: явж буй, зогссон, холболтгүй, огт холбогдоогүй; төлөвгүй машин — огт холбогдоогүй', () => {
    expect(rows.map((r) => [r.rec.name, r.status])).toEqual([
      ['Машин 2', 'stopped'],
      ['Машин 10', 'moving'],
      ['Шинэ', 'never'],
      ['Экскаватор', 'offline'],
    ]);
    expect(buildRows([{ id: id(9), name: 'x' }], [])[0]?.status).toBe('never');
    expect(countByStatus(rows)).toEqual({
      all: 4,
      moving: 1,
      idle: 0,
      stopped: 1,
      no_gps: 0,
      offline: 1,
      never: 1,
    });
  });

  it('хайлт: нэр, дугаар (зайгүй ч), марк, нэмэлт талбарын текст; төлөвтэй хамт', () => {
    const names = (q: string, s: Parameters<typeof filterRows>[2] = 'all') =>
      filterRows(rows, q, s).map((r) => r.rec.name);
    expect(names('1234уба')).toEqual(['Машин 10']);
    expect(names('5521 уна')).toEqual(['Машин 2']);
    expect(names('komatsu')).toEqual(['Экскаватор']);
    expect(names('медиум')).toEqual(['Машин 10']);
    expect(names('машин', 'stopped')).toEqual(['Машин 2']);
    expect(names('')).toHaveLength(4);
  });

  it('сүүлийн мессежийн хугацаа', () => {
    expect(formatAge(null, NOW)).toBe('—');
    expect(formatAge(NOW - 20_000, NOW)).toBe('одоо');
    expect(formatAge(NOW - 5 * 60_000, NOW)).toBe('5 мин');
    expect(formatAge(NOW - 3 * 3600_000, NOW)).toBe('3 цаг');
    expect(formatAge(NOW - 3 * 86_400_000, NOW)).toBe('3 хоног');
    expect(formatAge(NOW + 60_000, NOW)).toBe('одоо');
  });

  it('нэмэлт талбарын утга', () => {
    const def = (type: FieldDef['type']): FieldDef => ({ key: 'k', label: 'K', type, options: null, position: 0 });
    expect(formatCustom(def('boolean'), true)).toBe('Тийм');
    expect(formatCustom(def('boolean'), false)).toBe('Үгүй');
    expect(formatCustom(def('text'), undefined)).toBe('—');
    expect(formatCustom(def('text'), 'А ХХК')).toBe('А ХХК');
    expect(formatCustom(def('number'), { a: 1 })).toBe('—');
  });
});
