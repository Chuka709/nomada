import { describe, expect, it, vi } from 'vitest';
import {
  copyOptions,
  copySettings,
  inGroup,
  labelOf,
  pickedSensors,
  sensorChange,
  sensorOptions,
  valueText,
} from '../src/units/copy-api';
import type { Sensor } from '@/sensors/sensor-api';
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
    await copySettings('u1', ['u2'], ['make', 'custom_fields.firm', 'sensors.s1'], true, true, fetchFn);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('/api/v1/units/u1/copy-settings');
    expect(JSON.parse(init?.body as string)).toEqual({
      unit_ids: ['u2'],
      fields: ['make'],
      custom_fields: ['firm'],
      sensor_ids: ['s1'],
      sensor_calibration: true,
      validate_only: true,
    });
  });

  it('мэдрэгч: хүснэгттэйг тэмдэглэнэ, өөрчлөлтийг үгээр', () => {
    const base = { kind: 'voltage', unit: 'В', only_ignition_on: false, show: true } as const;
    const cal = { valid_from: null, valid_min: null, valid_max: null };
    const sensors: Sensor[] = [
      {
        ...base,
        id: 'a',
        name: 'Хүчдэл',
        sources: [{ param: 'power', factor: 1 }],
        calibrations: [{ ...cal, table: [] }],
      },
      {
        ...base,
        id: 'b',
        name: 'Түлш',
        sources: [{ param: 'adc1', factor: 1 }],
        calibrations: [
          {
            ...cal,
            table: [
              { x: 0, y: 0 },
              { x: 5, y: 400 },
            ],
          },
        ],
      },
    ];
    expect(sensorOptions(sensors).map((o) => [o.key, o.value, o.preselect])).toEqual([
      ['sensors.a', 'power', true],
      ['sensors.b', 'adc1 · тохируулгын хүснэгттэй', true],
    ]);
    expect(pickedSensors(['make', 'sensors.b'], sensors).map((s) => s.id)).toEqual(['b']);
    const text = (field: string, from: unknown, calibration = false) =>
      sensorChange({ field, from }, sensors, calibration);
    expect(text('make', null)).toBeNull();
    expect(text('sensors.a', null)).toEqual({ name: 'Хүчдэл', text: 'шинээр нэмнэ' });
    expect(text('sensors.b', null)?.text).toBe('шинээр нэмнэ, хүснэгтийг нь дараа оруулна');
    expect(text('sensors.b', null, true)?.text).toBe('шинээр нэмнэ');
    expect(text('sensors.b', ['unit', 'calibrations'], true)?.text).toBe('нэгж, тохируулга солигдоно');
  });
});
