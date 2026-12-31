import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  caution,
  createPlans,
  emptyValues,
  fromPlan,
  intervalText,
  listMaintenance,
  type MaintenancePlan,
  measures,
  shortText,
  toPayload,
  whole,
} from '@/units/maintenance-api';
import { maintenanceItems } from '@/today/today';
import { METRIC, rememberUnits } from '@/ui/units';

const plan = (o: Partial<MaintenancePlan> = {}): MaintenancePlan => ({
  id: 'p1',
  unit: { id: 'u1', name: 'Ачааны 1', plate_number: null, type: 'truck', icon: null, color: null },
  name: 'Тос',
  every_km: 10_000,
  every_hours: null,
  every_months: null,
  done_on: '2026-12-01',
  extra_km: 0,
  extra_hours: 0,
  note: null,
  state: 'ok',
  used_km: 8200,
  used_hours: 40,
  unknown_days: 0,
  due_on: null,
  days_left: null,
  pending: false,
  ...o,
});
const digits = (s: string): string => s.replace(/[\s,]/g, '');

describe('явц', () => {
  it('зөвхөн оруулсан давтамжийг, хэтэрсэн ч дүүрэн хүртэл', () => {
    expect(measures(plan()).map((m) => [m.key, digits(m.text), m.part])).toEqual([['km', '8200/10000км', 0.82]]);
    const all = plan({ every_hours: 20, every_months: 1, due_on: '2027-01-01', days_left: -3 });
    expect(measures(all).map((m) => [m.key, m.part])).toEqual([
      ['km', 0.82],
      ['hours', 1],
      ['days', 1],
    ]);
    expect(shortText(plan({ every_months: 1, due_on: '2027-01-01', days_left: 1 }))).toBe(
      '2027-01-01 · 1 хоног үлдсэн',
    );
    expect(digits(intervalText(all))).toBe('10000кмэсвэл20мотоцагэсвэл1сар');
    expect(intervalText(plan({ every_km: null, every_months: 24 }))).toBe('2 жил');
  });
  it('тоо бүрэн биш бол хэлнэ', () => {
    expect(caution(plan())).toBeNull();
    expect(caution(plan({ unknown_days: 3 }))).toBeNull();
    expect(caution(plan({ unknown_days: 3, every_hours: 5 }))).toContain('3 өдрийн');
    expect(caution(plan({ pending: true }))).toBe('Өмнөх өдрүүдийг тооцож байна');
  });
});

describe('маягт', () => {
  const v = { ...emptyValues('2026-12-31'), name: ' Тос ', every_km: '10 000' };
  it('зайтай тоо, хоосон талбар', () => {
    expect(whole('10,000', 1, 20_000)).toBe(10_000);
    expect(whole(' ', 1, 5)).toBeNull();
    expect(whole('1.5', 1, 5)).toBeUndefined();
    expect(toPayload(v, '2026-12-31')).toMatchObject({
      ok: true,
      body: { name: 'Тос', every_km: 10_000, every_hours: null, extra_km: 0, note: null },
    });
  });
  it('алдаа талбартаа; ирээдүйн өдөр, давтамжгүй', () => {
    const r = toPayload({ ...v, name: '', every_km: '', done_on: '2027-01-01' }, '2026-12-31');
    expect(r.ok ? [] : Object.keys(r.errors).sort()).toEqual(['done_on', 'every_km', 'name']);
    const bad = toPayload({ ...v, every_km: '0', every_months: 'x' }, '2026-12-31');
    expect(bad.ok ? [] : Object.keys(bad.errors)).toEqual(['every_km', 'every_months']);
  });
  it('давтамжгүй болсон хэмжүүрийн нэмэлт тоог илгээхгүй', () => {
    const r = toPayload({ ...v, every_km: '', every_months: '6', extra_km: '500', extra_hours: '5' }, '2026-12-31');
    expect(r).toMatchObject({ ok: true, body: { extra_km: 0, extra_hours: 0, every_months: 6 } });
  });
});

describe('миль', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it('оруулсан миль дахин нээхэд хэвээр', () => {
    vi.stubGlobal('document', { cookie: '' });
    vi.stubGlobal('window', { location: { protocol: 'http:' } });
    rememberUnits({ distance: 'mi', volume: 'l' });
    const r = toPayload({ ...emptyValues('2026-12-31'), name: 'x', every_km: '6000' }, '2026-12-31');
    if (!r.ok) throw new Error('алдаа');
    expect(r.body.every_km).toBe(9656);
    expect(fromPlan(plan({ every_km: r.body.every_km })).every_km).toBe('6000');
    rememberUnits(METRIC);
  });
});

it('«Өнөөдөр»: хэвийн нь орохгүй, хэтэрсэн нь дээгүүр түвшинд', () => {
  const items = maintenanceItems([
    plan({ id: 'a', state: 'overdue' }),
    plan({ id: 'b', state: 'soon' }),
    plan({ id: 'c' }),
  ]);
  expect(items.map((i) => [i.key, i.level, i.href])).toEqual([
    ['maintenance-a', 'medium', '/units/maintenance?unit=u1'],
    ['maintenance-b', 'low', '/units/maintenance?unit=u1'],
  ]);
});

it('хүсэлтийн хэлбэр', async () => {
  const seen: [string, string | undefined][] = [];
  const f = ((url: string, init?: RequestInit) => {
    seen.push([url, init?.body as string | undefined]);
    const body = init?.method === 'POST' ? { created: 1, skipped: 1 } : { data: [plan()], next_cursor: null };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  }) as typeof fetch;
  await listMaintenance({ unit: 'u1', state: 'soon', q: ' a ' }, 'c', 5, f);
  expect(seen[0]?.[0]).toBe('/api/v1/maintenance?limit=5&unit_id=u1&state=soon&q=a&after=c');
  const p = toPayload({ ...emptyValues('2026-12-31'), name: 'x', every_months: '1' }, '2026-12-31');
  if (!p.ok) throw new Error('алдаа');
  expect(await createPlans(['u1', 'u2'], p.body, f)).toEqual({ created: 1, skipped: 1 });
  expect(JSON.parse(seen[1]?.[1] ?? '')).toMatchObject({ unit_ids: ['u1', 'u2'], every_months: 1 });
});
