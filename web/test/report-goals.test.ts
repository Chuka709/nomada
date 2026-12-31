import { describe, expect, it } from 'vitest';
import { GOALS, goalStart, runName, sameTables, startFrom, tablesName } from '@/reports/goals';
import type { ReportRun } from '@/reports/reports-api';

const run = (x: Partial<ReportRun>): ReportRun => ({
  id: 'r',
  name: null,
  order: { scope: { all: true, unit_ids: [], group_ids: [] }, speed_limit_kmh: 60, geofence_ids: [] },
  tables: ['summary', 'daily', 'trips'],
  schedule_name: null,
  scope_label: 'Бүх машин',
  units_total: 1,
  units_done: 1,
  from_date: '2026-11-01',
  to_date: '2026-11-30',
  timezone: 'Asia/Ulaanbaatar',
  status: 'done',
  error: null,
  result: null,
  created_at: '2026-12-05T02:00:00Z',
  finished_at: null,
  expires_at: '2027-01-04T02:00:00Z',
  ...x,
});

describe('тайлангийн нэр', () => {
  it('өгсөн нэр, хуваарь, зорилго, хүснэгтийн дарааллаар', () => {
    expect(runName(run({ name: 'Миний', schedule_name: 'Х' }))).toBe('Миний');
    expect(runName(run({ schedule_name: 'Х' }))).toBe('Х');
    expect(runName(run({}))).toBe('Гүйлт');
  });
  it('зорилготой таарахгүй бол эхний хоёр хүснэгт; танигдаагүйг алгасна', () => {
    expect(tablesName(['summary', 'chat'])).toBe('Хураангуй, Чат');
    expect(tablesName(['stops', 'chat', 'summary', 'daily'])).toBe('Хураангуй, Өдрөөр +2');
    expect(tablesName(['шинэ'])).toBe('Тайлан');
  });
  it('зорилго бүр өөр хүснэгттэй', () => {
    for (const g of GOALS) expect(GOALS.filter((x) => sameTables(x.tables, g.tables))).toEqual([g]);
  });
});

describe('бэлэн зорилготой нээх', () => {
  it('сонгосон хүснэгт, хугацаа', () => {
    expect(goalStart(['driver_score'], 'last_month', new Date('2027-01-10T02:00:00Z'))).toMatchObject({
      tables: ['driver_score'],
      order: { scope: { all: true } },
      dates: { from: '2026-12-01', to: '2026-12-31' },
    });
    expect(tablesName(['driver_score'])).toBe('Жолоодлогын үнэлгээ');
  });
});

describe('дахин гаргах', () => {
  const now = new Date('2027-01-10T02:00:00Z');
  it('«Өнгөрсөн сар» байсан бол одоогийн өнгөрсөн сар', () => {
    expect(startFrom(run({}), now)).toMatchObject({
      preset: 'last_month',
      dates: { from: '2026-12-01', to: '2026-12-31' },
    });
  });
  it('өөр хугацаа хэвээрээ, сонголт дагаж ирнэ; хасагдсан хүснэгт орхигдоно', () => {
    const s = startFrom(run({ from_date: '2026-11-03', name: 'А', tables: ['speeding', 'хуучин'] }), now);
    expect(s).toMatchObject({ name: 'А', preset: 'custom', dates: { from: '2026-11-03', to: '2026-11-30' } });
    expect(s.tables).toEqual(['speeding']);
    expect(s.order.speed_limit_kmh).toBe(60);
  });
});
