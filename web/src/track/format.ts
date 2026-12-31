import { t } from '@/i18n/t';
import { dateTime, userZone } from '@/ui/zone';

/** «12-16 13:07», хэрэглэгчийн цагийн бүсээр. */
export const fmtTime = (ms: number): string => dateTime(ms, userZone()).slice(5, 16);
export const fmtDur = (ms: number): string => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? t('{0} мин', String(m)) : t('{0} ц {1} мин', String(Math.floor(m / 60)), String(m % 60));
};
/** Явсан хугацаа: нийт хугацаанаас зогсолтуудыг хассан. Самбар, явсан зам хоёрт ижил тоо гарна. */
export const drivingMs = (stats: { durationMs: number }, stops: readonly { start: number; end: number }[]): number =>
  Math.max(0, stats.durationMs - stops.reduce((n, s) => n + s.end - s.start, 0));
