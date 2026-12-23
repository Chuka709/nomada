import { describe, expect, it, vi } from 'vitest';
import { cleaned, failText, nextText, toInput, whenLabel } from '@/reports/schedule-format';
import { leaveSchedule, listSchedules, type ReportSchedule, saveSchedule } from '@/reports/reports-api';

const schedule: ReportSchedule = {
  id: 's1',
  template_id: 't1',
  template_name: 'Өглөөний',
  frequency: 'weekly',
  weekday: 1,
  month_day: null,
  hour: 8,
  timezone: 'Asia/Ulaanbaatar',
  enabled: true,
  next_run_at: '2026-12-28T00:00:00.000Z',
  last_run_at: null,
  author: null,
  recipients: [{ id: 'u1', name: 'Бат', state: 'failed', error: 'no_units' }],
  can_edit: true,
  mine: true,
};
const reply = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(() => Promise.resolve(new Response(body === null ? null : JSON.stringify(body), { status })));

describe('хуваарийн текст', () => {
  it('давтамж, дараагийн цаг байгууллагын бүсээр', () => {
    expect(whenLabel(schedule)).toBe('Даваа гараг бүр 08:00');
    expect(whenLabel({ ...schedule, frequency: 'monthly', month_day: 5, hour: 17 })).toBe('Сар бүрийн 5-нд 17:00');
    expect(whenLabel({ ...schedule, frequency: 'daily' })).toBe('Өдөр бүр 08:00');
    expect(nextText(schedule)).toBe('2026-12-28 08:00');
    expect(nextText({ ...schedule, next_run_at: null })).toBe('–');
  });
  it('алдааны шалтгаан; шинэ код ч текстгүй үлдэхгүй', () => {
    expect(failText('no_units')).toBe('харах машингүй');
    expect(failText('шинэ')).toBe('тайлан гарсангүй');
  });
  it('давтамжид хамаагүй талбарыг цэвэрлэнэ', () => {
    const d = toInput(schedule);
    expect(cleaned({ ...d, frequency: 'daily' })).toMatchObject({ weekday: null, month_day: null });
    expect(cleaned({ ...d, frequency: 'monthly' })).toMatchObject({ weekday: null, month_day: 1 });
    expect(cleaned({ ...d, weekday: null })).toMatchObject({ weekday: 1, month_day: null });
  });
});

it('API: жагсаалт, шинэ POST, засах PUT, татгалзах DELETE', async () => {
  expect(await listSchedules(reply({ data: [schedule] }))).toEqual([schedule]);
  const post = reply(schedule, 201);
  await saveSchedule(toInput(schedule), null, post);
  expect(post.mock.calls[0]?.[0]).toBe('/api/v1/reports/schedules');
  expect(post.mock.calls[0]?.[1]?.method).toBe('POST');
  const put = reply(schedule);
  await saveSchedule(toInput(schedule), 's1', put);
  expect([put.mock.calls[0]?.[0], put.mock.calls[0]?.[1]?.method]).toEqual(['/api/v1/reports/schedules/s1', 'PUT']);
  const leave = reply(null, 204);
  await leaveSchedule('s1', leave);
  expect(leave.mock.calls[0]?.[0]).toBe('/api/v1/reports/schedules/s1/recipients/me');
});
