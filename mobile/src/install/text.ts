import { dayMonth, dayOffset, isoDate } from '@/dates';
import type { InstallerJob } from './api';
import { t } from '@/i18n/t';

/** Сүүлийн өдөр нь `expires_at`-ийн өмнөх агшин: хугацаа шөнө дундад дуусна. */
export function deadlineText(job: Pick<InstallerJob, 'expires_at' | 'timezone'>, now: number): string {
  const last = isoDate(Date.parse(job.expires_at) - 1000, job.timezone);
  const left = dayOffset(last, now, job.timezone);
  if (left <= 0) return t('Өнөөдөр дуусна');
  if (left === 1) return t('Маргааш дуусна');
  return t('{0}-ыг дуустал', dayMonth(last));
}
