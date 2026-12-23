// Цагийг богино бичвэр болгоно (хэрэглэгчийн цагийн бүсээр).
const two = (n: number): string => String(n).padStart(2, '0');
export const clock = (d: Date): string => `${two(d.getHours())}:${two(d.getMinutes())}`;
/** Өнөөдөр бол «10:18», өчигдөр «Өчигдөр 10:18», бусад нь «12-05 10:18» (хэрэглэгчийн цагийн бүсээр). */
export function whenText(iso: string, now: Date): string {
  const d = new Date(iso);
  if (d.toDateString() === now.toDateString()) return clock(d);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return `Өчигдөр ${clock(d)}`;
  const year = d.getFullYear() === now.getFullYear() ? '' : `${String(d.getFullYear())}-`;
  return `${year}${two(d.getMonth() + 1)}-${two(d.getDate())} ${clock(d)}`;
}
