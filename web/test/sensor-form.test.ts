import { describe, expect, it, vi } from 'vitest';
import { nearest, paths, scale } from '@/sensors/chart-scale';
import { lastValues, previewSensor, type Sensor } from '@/sensors/sensor-api';
import {
  check,
  EMPTY,
  emptyPeriod,
  fromSensor,
  fromSuggestion,
  pastedRows,
  toNumber,
  valueText,
} from '@/sensors/sensor-form';

const TZ = 'Asia/Ulaanbaatar';
const form = { ...EMPTY, name: 'Түлш', unit: 'л', sources: [{ param: 'fuel', factor: '1' }] };
const period = (rows: [string, string][], patch = {}) => ({
  ...emptyPeriod(),
  rows: rows.map(([x, y]) => ({ x, y })),
  ...patch,
});
const tableError = (rows: [string, string][]) =>
  check({ ...form, periods: [period(rows)] }, TZ).errors.periods[0]?.table;

describe('мэдрэгчийн маягт', () => {
  it('тоо: таслал, зай, хасах тэмдэг; тоо биш бол null', () => {
    expect(['1 024,5', '\u22125', '.5', '1e-3', ' 7 '].map(toNumber)).toEqual([1024.5, -5, 0.5, 0.001, 7]);
    expect(['', 'x', '1,2,3', '0x10', '1e99', '1.2.3'].map(toNumber)).toEqual([null, null, null, null, null, null]);
  });

  it('Excel, CSV-ээс буулгах: толгой, хоосон мөр алгасна', () => {
    const want = [
      { x: '0', y: '0' },
      { x: '12.5', y: '30' },
    ];
    for (const text of ['Мэдрэгч\tЛитр\r\n0\t0\r\n12,5\t30\r\n', '0;0\n\n12,5;30', '0 0\n12.5 30', '0,0\n12.5,30']) {
      expect(pastedRows(text), text).toEqual(want);
    }
    expect(pastedRows('сайн байна уу')).toEqual([]);
  });

  it('шалгалт: эрэмбэлж илгээнэ; ганц, давхардсан, буцсан цэг, хоосон нүд', () => {
    const ok = check(
      {
        ...form,
        periods: [
          period(
            [
              ['100', '50'],
              ['', ''],
              ['0', '0'],
            ],
            { min: '1' },
          ),
        ],
      },
      TZ,
    );
    expect(ok.body).toEqual({
      name: 'Түлш',
      kind: 'custom',
      unit: 'л',
      only_ignition_on: false,
      show: true,
      sources: [{ param: 'fuel', factor: 1 }],
      calibrations: [
        {
          valid_from: null,
          valid_min: 1,
          valid_max: null,
          table: [
            { x: 0, y: 0 },
            { x: 100, y: 50 },
          ],
        },
      ],
    });
    expect(tableError([['1', '1']])).toContain('2 цэг');
    expect(
      tableError([
        ['1', '1'],
        ['1,0', '2'],
      ]),
    ).toContain('ижил утга');
    expect(
      tableError([
        ['0', '0'],
        ['1', '50'],
        ['2', '5'],
      ]),
    ).toContain('нэг чиглэлд');
    expect(
      tableError([
        ['0', ''],
        ['1', '50'],
      ]),
    ).toContain('хоёр тоо');
    expect(check({ ...form, name: ' ', sources: [{ param: '', factor: '1' }] }, TZ).errors).toMatchObject({
      name: 'Нэр бичнэ үү',
      sources: 'Параметр сонгоно уу',
    });
    expect(check({ ...form, sources: [{ param: 'a', factor: '0' }] }, TZ).errors.sources).toContain('Үржүүлэгч');
    expect(check({ ...form, periods: [period([], { min: '5', max: '3' })] }, TZ).errors.periods[0]?.range).toContain(
      'Бага',
    );
  });

  it('үе: байгууллагын цагаар; хадгалсныг уншаад ижлээр буцаана', () => {
    const next = check({ ...form, periods: [period([]), period([], { date: '2026-12-01', time: '08:00' })] }, TZ);
    expect(next.body?.calibrations[1]?.valid_from).toBe('2026-12-01T00:00:00.000Z');
    expect(check({ ...form, periods: [period([]), period([])] }, TZ).errors.periods[1]?.date).toBe('Огноо сонгоно уу');
    const back = period([], { date: '2026-11-01' });
    expect(
      check({ ...form, periods: [period([]), period([], { date: '2026-12-01' }), back] }, TZ).errors.periods[2]?.date,
    ).toContain('хойш');
    const saved = { id: 'a', ...next.body } as Sensor;
    expect(check(fromSensor(saved, TZ), TZ).body).toEqual(next.body);
    const hours = fromSuggestion({
      name: 'x',
      kind: 'engine_hours',
      unit: 'цаг',
      sources: [{ param: 'hours', factor: 1 / 3_600_000 }],
    });
    expect(check(hours, TZ).body?.sources[0]?.factor).toBeCloseTo(1 / 3_600_000, 14);
  });

  it('утгын бичвэр', () => {
    const v = { kind: 'voltage', unit: 'В' } as const;
    expect([28.2719, 0, -4.5, 226651.647].map((x) => valueText(x, v))).toEqual([
      '28.27 В',
      '0 В',
      '−4.5 В',
      '226\u00a0652 В',
    ]);
    expect([0, 1].map((x) => valueText(x, { kind: 'digital', unit: '' }))).toEqual(['Үгүй', 'Тийм']);
  });
});

describe('график', () => {
  it('хуваарь: жигд алхам, утгыг багтаана; тогтмол утга голд', () => {
    expect(scale(0, 28.4).ticks).toEqual([0, 10, 20, 30]);
    expect(scale(23.1, 28.4).ticks).toEqual([22, 24, 26, 28, 30]);
    const flat = scale(0, 0);
    expect(flat.lo).toBeLessThan(0);
    expect(flat.hi).toBeGreaterThan(0);
    const tiny = scale(0.0011, 0.0012);
    expect(tiny.lo).toBeLessThanOrEqual(0.0011);
    expect(tiny.hi).toBeGreaterThanOrEqual(0.0012);
  });
  it('удаан тасарсан үед шугам тасарна', () => {
    const pt = (t: number, v: number) => ({ t, min: v, max: v, last: v });
    const s = [pt(0, 1), pt(10, 2), pt(100, 3)];
    const id = (v: number) => v;
    expect(paths(s, id, id, 20).line).toBe('M0.0 1.0h0.5H10.0V2.0M100.0 3.0h0.5');
    expect(nearest(s, 60)?.t).toBe(100);
    expect(nearest([], 60)).toBeNull();
  });
  it('шалгах хүсэлт: API-ийн алдааны текстийг дамжуулна', async () => {
    const fetchFn = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ detail: 'table: дор хаяж 2 цэг' }, { status: 400 })),
    );
    await expect(
      previewSensor(
        'u',
        { from: 'a', to: 'b', points: 10, sources: [], only_ignition_on: false, calibrations: [] },
        fetchFn,
      ),
    ).rejects.toThrow('2 цэг');
    expect(fetchFn.mock.calls[0]?.[0]).toBe('/api/v1/units/u/sensors/preview');
  });
});

it('самбарын утга: дарааллаар, танигдаагүй төрөл унагахгүй; талбар алга бол null', async () => {
  const v = { value: 1, unit: 'В', updated_at: '2026-12-01T00:00:00Z' };
  const reply = (body: unknown) => () => Promise.resolve(Response.json(body));
  const list = await lastValues(
    'u',
    reply({
      sensors: {
        b: { ...v, name: 'Б', kind: 'voltage', position: 1 },
        a: { ...v, name: 'А', kind: 'pressure', position: 0, value: null, unit: null },
      },
    }),
  );
  expect(list?.map((s) => [s.id, s.kind, s.value])).toEqual([
    ['a', 'custom', null],
    ['b', 'voltage', 1],
  ]);
  expect(await lastValues('u', reply({ sensors: {} }))).toEqual([]);
  expect(await lastValues('u', reply({ unit_id: 'u' }))).toBeNull();
});
