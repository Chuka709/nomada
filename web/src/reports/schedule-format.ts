import { dateTime } from './report-format';
import type { ReportSchedule, ScheduleInput } from './reports-api';

export const FREQUENCIES = [
  { key: 'daily', label: 'Өдөр бүр' },
  { key: 'weekly', label: 'Долоо хоног бүр' },
  { key: 'monthly', label: 'Сар бүр' },
] as const;
export const WEEKDAYS = ['Даваа', 'Мягмар', 'Лхагва', 'Пүрэв', 'Баасан', 'Бямба', 'Ням'] as const;
export const hourText = (h: number): string => `${String(h).padStart(2, '0')}:00`;

/** «Даваа гараг бүр 08:00». */
export function whenLabel(s: Pick<ReportSchedule, 'frequency' | 'weekday' | 'month_day' | 'hour'>): string {
  const at = hourText(s.hour);
  if (s.frequency === 'weekly') return `${WEEKDAYS[(s.weekday ?? 1) - 1] ?? ''} гараг бүр ${at}`;
  if (s.frequency === 'monthly') return `Сар бүрийн ${String(s.month_day ?? 1)}-нд ${at}`;
  return `Өдөр бүр ${at}`;
}
/** Тайланд орох хугацаа давтамжаас хамаарна. */
export const PERIOD_TEXT: Record<ReportSchedule['frequency'], string> = {
  daily: 'Өмнөх өдрийн тайлан',
  weekly: 'Өмнөх 7 хоногийн тайлан',
  monthly: 'Өмнөх сарын тайлан, бүтнээр',
};
/** `2026-12-24 08:00`, байгууллагын цагаар. */
export const nextText = (s: Pick<ReportSchedule, 'next_run_at' | 'timezone'>): string =>
  s.next_run_at ? dateTime(Date.parse(s.next_run_at), s.timezone).slice(0, 16) : '–';

const ERRORS: Record<string, string> = {
  no_access: 'тайлан үзэх эрхгүй',
  no_units: 'харах машингүй',
  too_many_units: '500-аас олон машинтай',
  email_rejected: 'и-мэйл хаяг буруу',
  email_service: 'и-мэйл илгээгдсэнгүй',
  cancelled: 'цуцалсан',
  timeout: 'тооцоо хэт удсан',
  too_many_rows: 'тайлан хэт том',
  too_many_points: 'мэдээлэл хэт олон',
};
export const failText = (code: string | null): string => ERRORS[code ?? ''] ?? 'тайлан гарсангүй';

export const toInput = (s: ReportSchedule): ScheduleInput => ({
  template_id: s.template_id,
  frequency: s.frequency,
  weekday: s.weekday,
  month_day: s.month_day,
  hour: s.hour,
  enabled: s.enabled,
  recipient_ids: s.recipients.map((r) => r.id),
});
/** Давтамжид хамаагүй талбарыг сервер татгалздаг. */
export const cleaned = (d: ScheduleInput): ScheduleInput => ({
  ...d,
  weekday: d.frequency === 'weekly' ? (d.weekday ?? 1) : null,
  month_day: d.frequency === 'monthly' ? (d.month_day ?? 1) : null,
});
