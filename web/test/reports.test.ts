import { describe, expect, it, vi } from 'vitest';
import {
  cellText,
  dateError,
  dateTime,
  duration,
  limitError,
  number,
  presetDates,
  statusText,
} from '@/reports/report-format';
import { createRun, downloadFile, type ReportRun, TABLES } from '@/reports/reports-api';

const TZ = 'Asia/Ulaanbaatar';

describe('тайлангийн утга', () => {
  it('цаг байгууллагын бүсээр, 24:00 биш 00:00', () => {
    expect(dateTime(Date.parse('2026-12-14T16:00:05Z'), TZ)).toBe('2026-12-15 00:00:05');
  });
  it('хугацаа, тоо', () => {
    expect(duration(100 * 3_600_000 + 61_000)).toBe('100:01:01');
    expect(number(1234567.891, 2)).toBe('1\u00a0234\u00a0567.89');
    expect(number(999, 0)).toBe('999');
  });
  it('төрлөөр; танигдаагүй төрөл текстээр', () => {
    const c = (type: string) => ({ key: 'x', label: 'x', type });
    expect(cellText(null, c('km'), TZ)).toBe('–');
    expect(cellText(0, c('km'), TZ)).toBe('0.00');
    expect(cellText(12.34, c('speed'), TZ)).toBe('12.3');
    expect(cellText(7, c('litre'), TZ)).toBe('7');
  });
});

describe('хугацаа', () => {
  it('сар, жилийн зааг', () => {
    const now = new Date(2027, 0, 1, 9);
    expect(presetDates('yesterday', now)).toEqual({
      from: '2026-12-31',
      to: '2026-12-31',
    });
    expect(presetDates('week', now)).toEqual({
      from: '2026-12-26',
      to: '2027-01-01',
    });
    expect(presetDates('last_month', now)).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    });
  });
  it('93 хоног орно, 94 орохгүй', () => {
    expect(dateError('2026-01-01', '2026-04-03')).toBeNull();
    expect(dateError('2026-01-01', '2026-04-04')).toContain('93');
    expect(dateError('2026-01-02', '2026-01-01')).not.toBeNull();
    expect(dateError('', '2026-01-01')).not.toBeNull();
  });
});

it('хурдны хязгаар', () => {
  expect(['5', '80', ' 200 '].map(limitError)).toEqual([null, null, null]);
  for (const v of ['', '4', '201', '80.5', '-9', 'x']) expect(limitError(v)).not.toBeNull();
});
it('хүснэгтийн нэр давтагдахгүй', () => {
  expect(new Set(TABLES).size).toBe(12);
});

describe('API', () => {
  const run = {
    id: 'r',
    tables: ['trips'],
    scope_label: 'Бүх машин',
    units_total: 5,
    units_done: 2,
    from_date: '2026-12-01',
    to_date: '2026-12-01',
    timezone: TZ,
    status: 'running',
    error: null,
    result: null,
    created_at: '',
    finished_at: null,
    expires_at: '',
  } satisfies ReportRun;
  it('захиалга', async () => {
    const f = vi.fn<typeof fetch>(() => Promise.resolve(Response.json(run, { status: 202 })));
    const r = await createRun(
      {
        tables: ['trips'],
        scope: { all: true, unit_ids: [], group_ids: [] },
        from_date: '2026-12-01',
        to_date: '2026-12-01',
      },
      f,
    );
    expect(statusText(r)).toBe('2/5 машин');
    expect(f.mock.calls[0]?.[0]).toBe('/api/v1/reports/runs');
  });
  it('файл: алдааны бие файл болж хадгалагдахгүй', async () => {
    const f = (status: number) => () => Promise.resolve(new Response('x', { status }));
    expect(await (await downloadFile('r', 'csv', 'trips', f(200))).text()).toBe('x');
    await expect(downloadFile('r', 'xlsx', 'trips', f(403))).rejects.toMatchObject({ status: 403 });
    await expect(downloadFile('r', 'xlsx', 'trips', f(503))).rejects.toThrow('503');
  });
});
