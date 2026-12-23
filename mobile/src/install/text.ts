import { dayOffset, isoDate } from '@/dates';
import type { InstallerJob } from './api';

/** Сүүлийн өдөр нь `expires_at`-ийн өмнөх агшин: хугацаа шөнө дундад дуусна. */
export function deadlineText(job: Pick<InstallerJob, 'expires_at' | 'timezone'>, now: number): string {
  const last = isoDate(Date.parse(job.expires_at) - 1000, job.timezone);
  const left = dayOffset(last, now, job.timezone);
  if (left <= 0) return 'Өнөөдөр дуусна';
  if (left === 1) return 'Маргааш дуусна';
  return `${Number(last.slice(5, 7))}-р сарын ${Number(last.slice(8))}-ыг дуустал`;
}
