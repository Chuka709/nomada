import { describe, expect, it, vi } from 'vitest';
import type { Sensor } from '@/sensors/sensor-api';
import { applyTemplate, contentOptions, droppedFrom, saveTemplate, type UnitTemplate } from '@/units/templates-api';
import type { FieldDef } from '@/units/units-list';

const sensor = (id: string, name: string, table: { x: number; y: number }[] = []): Sensor => ({
  id,
  name,
  kind: 'voltage',
  unit: 'В',
  sources: [{ param: 'power', factor: 1 }],
  only_ignition_on: false,
  calibrations: [{ valid_from: null, valid_min: null, valid_max: null, table }],
  show: true,
});
const defs = [{ key: 'firm', label: 'Компани', type: 'text', position: 0 }] as unknown as FieldDef[];
const template: UnitTemplate = {
  id: 't1',
  name: 'Howo',
  version: 3,
  content: {
    fields: { type: 'truck', capacity_kg: 25_000 },
    custom_fields: { firm: 'Алтан зам', gone: 'x' },
    sensors: [sensor('s1', 'Хүчдэл'), sensor('s2', 'Түлш', [{ x: 0, y: 0 }])],
    sensor_calibration: false,
  },
  units_total: 2,
  units_outdated: 1,
  updated_at: '2026-12-29T00:00:00.000Z',
};

describe('машины загвар', () => {
  it('агуулга: утгатайгаа, устсан нэмэлт талбаргүй, хүснэгт хуулагдахгүйг хэлнэ', () => {
    expect(contentOptions(template.content, defs).map((o) => [o.label, o.value])).toEqual([
      ['Төрөл', 'Ачааны'],
      ['Даац', '25 тн'],
      ['Компани', 'Алтан зам'],
      ['Мэдрэгч: Хүчдэл', 'power'],
      ['Мэдрэгч: Түлш', 'power · хүснэгтийг машин бүрд оруулна'],
    ]);
  });
  it('шинэчлэхэд хасагдах зүйлс; мэдрэгчийг нэрээр нь таньна', () => {
    const now = [sensor('x9', 'хүчдэл')];
    expect(droppedFrom(template.content, ['type', 'sensors.x9'], now, defs)).toEqual(['Даац', 'Компани', 'Түлш']);
    const all = ['type', 'capacity_kg', 'custom_fields.firm', 'sensors.x9', 'sensors.x8'];
    expect(droppedFrom(template.content, all, [...now, sensor('x8', 'Түлш')], defs)).toEqual([]);
  });
  it('шинэ бол POST, байгаа бол хувилбартайгаа PATCH; хэрэглэхэд хувилбар явна', async () => {
    const fetchFn = vi.fn<typeof fetch>(() => Promise.resolve(Response.json(template)));
    await saveTemplate('Howo', 'u1', ['type', 'sensors.s1'], true, fetchFn);
    await saveTemplate(template, 'u1', ['type'], false, fetchFn);
    fetchFn.mockImplementation(() => Promise.resolve(Response.json({ changed: [], unchanged: 1 })));
    await applyTemplate(template, ['u2'], true, fetchFn);
    const sent = fetchFn.mock.calls.map(([url, init]) => [
      url,
      init?.method,
      JSON.parse(init?.body as string) as unknown,
    ]);
    const from = { unit_id: 'u1', fields: ['type'], custom_fields: [], sensor_ids: [], sensor_calibration: false };
    expect(sent).toEqual([
      [
        '/api/v1/unit-templates',
        'POST',
        { name: 'Howo', from: { ...from, sensor_ids: ['s1'], sensor_calibration: true } },
      ],
      ['/api/v1/unit-templates/t1', 'PATCH', { version: 3, from }],
      ['/api/v1/unit-templates/t1/apply', 'POST', { version: 3, unit_ids: ['u2'], validate_only: true }],
    ]);
  });
});
