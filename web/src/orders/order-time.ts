// Захиалгын цаг: байгууллагын цагийн бүсээр харуулж, бичсэнийг UTC болгоно.
import { dateTime } from '@/reports/report-format';

const wall = (ms: number, tz: string): number => Date.parse(`${dateTime(ms, tz).replace(' ', 'T')}Z`);

/** `2026-12-24` + `09:30` (байгууллагын цаг) → UTC ISO. */
export function zonedIso(date: string, time: string, tz: string): string {
  const want = Date.parse(`${date}T${time}:00Z`);
  let ms = want;
  // Хоёр удаа: цагийн шилжилтийн ойролцоо эхний зөрүү өөр байж болно.
  for (let i = 0; i < 2; i += 1) ms -= wall(ms, tz) - want;
  return new Date(ms).toISOString();
}
/** UTC ISO → байгууллагын `{date, time}`. */
export function localParts(iso: string | null, tz: string): { date: string; time: string } {
  if (!iso) return { date: '', time: '' };
  const [date = '', time = ''] = dateTime(Date.parse(iso), tz).split(' ');
  return { date, time: time.slice(0, 5) };
}
export const stamp = (iso: string, tz: string): string => dateTime(Date.parse(iso), tz).slice(0, 16);

export const DAY_START = '00:00';
export const DAY_END = '23:59';
/** «2026-12-24 09:00–12:00»; өдөржин бол зөвхөн огноо. */
export function windowText(w: { from: string | null; to: string | null }, tz: string): string | null {
  const [a, b] = [localParts(w.from, tz), localParts(w.to, tz)];
  if (a.date && a.date === b.date) {
    return a.time === DAY_START && b.time === DAY_END ? a.date : `${a.date} ${a.time}–${b.time}`;
  }
  if (a.date && b.date) return `${a.date} ${a.time} – ${b.date} ${b.time}`;
  if (a.date) return `${a.date} ${a.time}-аас`;
  return b.date ? `${b.date} ${b.time} хүртэл` : null;
}
