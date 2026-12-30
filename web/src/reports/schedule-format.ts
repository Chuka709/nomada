import { t } from '@/i18n/t';
import { dateTime } from './report-format';
import type { ReportSchedule, ScheduleInput } from './reports-api';

export const FREQUENCIES = [
  { key: 'daily', label: t('Өдөр бүр') },
  { key: 'weekly', label: t('Долоо хоног бүр') },
  { key: 'monthly', label: t('Сар бүр') },
] as const;
export const WEEKDAYS = [t('Даваа'), t('Мягмар'), t('Лхагва'), t('Пүрэв'), t('Баасан'), t('Бямба'), t('Ням')] as const;
export const hourText = (h: number): string => `${String(h).padStart(2, '0')}:00`;

/** «Даваа гараг бүр 08:00». */
export function whenLabel(s: Pick<ReportSchedule, 'frequency' | 'weekday' | 'month_day' | 'hour'>): string {
  const at = hourText(s.hour);
  if (s.frequency === 'weekly') return t('{0} гараг бүр {1}', WEEKDAYS[(s.weekday ?? 1) - 1] ?? '', at);
  if (s.frequency === 'monthly') return t('Сар бүрийн {0}-нд {1}', String(s.month_day ?? 1), at);
  return t('Өдөр бүр {0}', at);
}
/** Тайланд орох хугацаа давтамжаас хамаарна. */
export const PERIOD_TEXT: Record<ReportSchedule['frequency'], string> = {
  daily: t('Өмнөх өдрийн тайлан'),
  weekly: t('Өмнөх 7 хоногийн тайлан'),
  monthly: t('Өмнөх сарын тайлан, бүтнээр'),
};
/** `2026-12-24 08:00`, байгууллагын цагаар. */
export const nextText = (s: Pick<ReportSchedule, 'next_run_at' | 'timezone'>): string =>
  s.next_run_at ? dateTime(Date.parse(s.next_run_at), s.timezone).slice(0, 16) : '–';

const ERRORS: Record<string, string> = {
  no_access: t('тайлан үзэх эрхгүй'),
  no_units: t('харах машингүй'),
  too_many_units: t('500-аас олон машинтай'),
  email_rejected: t('и-мэйл хаяг буруу'),
  email_service: t('и-мэйл илгээгдсэнгүй'),
  cancelled: t('цуцалсан'),
  timeout: t('тооцоо хэт удсан'),
  too_many_rows: t('тайлан хэт том'),
  too_many_points: t('мэдээлэл хэт олон'),
};
export const failText = (code: string | null): string => ERRORS[code ?? ''] ?? t('тайлан гарсангүй');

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
