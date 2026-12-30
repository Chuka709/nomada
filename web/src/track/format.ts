import { t } from '@/i18n/t';
import { dateTime, userZone } from '@/ui/zone';

/** «12/16 13:07», хэрэглэгчийн цагийн бүсээр. */
export const fmtTime = (ms: number): string => dateTime(ms, userZone()).slice(5, 16).replace('-', '/');
export const fmtDur = (ms: number): string => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? t('{0} мин', String(m)) : t('{0} ц {1} мин', String(Math.floor(m / 60)), String(m % 60));
};
