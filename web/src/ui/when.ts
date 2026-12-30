// Цагийг богино бичвэр болгоно (хэрэглэгчийн цагийн бүсээр).
import { t } from '@/i18n/t';
import { addDays, dateTime, userZone } from './zone';

export const clock = (d: Date, tz = userZone()): string => dateTime(d.getTime(), tz).slice(11, 16);
/** Өнөөдөр бол «10:18», өчигдөр «Өчигдөр 10:18», бусад нь «12-05 10:18». */
export function whenText(iso: string, now: Date, tz = userZone()): string {
  const [at, today] = [dateTime(Date.parse(iso), tz), dateTime(now.getTime(), tz)];
  const [day, time] = [at.slice(0, 10), at.slice(11, 16)];
  if (day === today.slice(0, 10)) return time;
  if (day === addDays(today.slice(0, 10), -1)) return t('Өчигдөр {0}', time);
  return at.slice(day.slice(0, 4) === today.slice(0, 4) ? 5 : 0, 16);
}
