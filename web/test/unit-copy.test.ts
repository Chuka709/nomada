import { describe, expect, it, vi } from 'vitest';
import { copyOptions, copySettings, inGroup, labelOf, valueText } from '../src/units/copy-api';
import type { BriefUnit, Group } from '../src/units/groups-api';
import { ApiUnit } from '../src/units/unit-form';
import type { FieldDef } from '../src/units/units-list';

const defs: FieldDef[] = [
  { key: 'firm', label: 'Компани', type: 'text', options: null, position: 1 },
  { key: 'gps', label: 'GPS-тэй', type: 'boolean', options: null, position: 2 },
];
const unit = ApiUnit.parse({
  id: '019b0000-0000-4000-8000-00000000000a',
  name: 'Ачаа 1',
  plate_number: null,
  vin: null,
  type: 'truck',
  icon: null,
  color: 'red',
  ignition_sensor: 'none',
  make: 'Howo',
  model: null,
  year: 2020,
  fuel_type: 'diesel',
  capacity_kg: 25_500,
  custom_fields: { gps: false },
});

describe('тохиргоо хуулах', () => {
  it('хоосон талбарыг сонгуулахгүй; машин бүрд өөр байж болохыг урьдчилж сонгохгүй', () => {
    const o = copyOptions(unit, defs);
    expect(o.filter((x) => x.preselect).map((x) => x.key)).toEqual([
      'type',
      'make',
      'year',
      'fuel_type',
      'capacity_kg',
    ]);
    expect(o.filter((x) => x.value === null).map((x) => x.key)).toEqual(['model', 'icon', 'custom_fields.firm']);
    const text = Object.fromEntries(o.map((x) => [x.key, x.value]));
    expect(text).toMatchObject({ type: 'Ачааны', capacity_kg: '25.5 тн', ignition_sensor: 'Холбогдоогүй' });
    // «Үгүй» нь хоосон биш.
    expect(text['custom_fields.gps']).toBe('Үгүй');
  });

  it('аяллын босго: анхдагч бол сонгохгүй, тохируулсан бол сонгоно', () => {
    const of = (min: number) =>
      copyOptions({ ...unit, stop_min_minutes: min }, defs).find((o) => o.key === 'stop_min_minutes');
    expect(of(5)).toMatchObject({ value: '5 мин', preselect: false });
    expect(of(15)).toMatchObject({ value: '15 мин', preselect: true });
  });

  it('өөрчлөлтийн текст', () => {
    expect(valueText('make', null, defs)).toBe('хоосон');
    expect(valueText('custom_fields.gps', true, defs)).toBe('Тийм');
    expect(labelOf('custom_fields.firm', defs)).toBe('Компани');
    expect(labelOf('year', defs)).toBe('Он');
  });

  it('бүлэг дэд бүлгүүдтэйгээ, эх машингүй', () => {
    const groups = [
      { id: 'g1', parent_id: null },
      { id: 'g2', parent_id: 'g1' },
      { id: 'g3', parent_id: null },
    ] as Group[];
    const units = [
      { id: 'a', group_ids: ['g1'] },
      { id: 'b', group_ids: ['g2'] },
      { id: 'c', group_ids: ['g3'] },
      { id: 'd', group_ids: [] },
    ] as unknown as BriefUnit[];
    expect(inGroup(units, groups, 'g1', 'a').map((u) => u.id)).toEqual(['b']);
    expect(inGroup(units, groups, '', 'a').map((u) => u.id)).toEqual(['b', 'c', 'd']);
  });

  it('үндсэн ба нэмэлт талбарыг салгаж илгээнэ', async () => {
    const fetchFn = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ changed: [], unchanged: 1 })));
    await copySettings('u1', ['u2'], ['make', 'custom_fields.firm'], true, fetchFn);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('/api/v1/units/u1/copy-settings');
    expect(JSON.parse(init?.body as string)).toEqual({
      unit_ids: ['u2'],
      fields: ['make'],
      custom_fields: ['firm'],
      validate_only: true,
    });
  });
});
