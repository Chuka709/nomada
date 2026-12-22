// Төвийн жагсаалтын тооцоо, текст (UI-гүй, тестлэгдэнэ).
import type { Action, Alert, AlertPage } from './alerts-api';
import { durationText } from './rule-form';

/** Эрэмбэ: API-тай ижил — мэдэгдсэн цаг, дараа нь id, шинэ нь эхэнд. */
const newerFirst = (a: Alert, b: Alert): number =>
  Date.parse(b.fired_at) - Date.parse(a.fired_at) || (a.id === b.id ? 0 : a.id < b.id ? 1 : -1);

/**
 * Эхний хуудсыг дахин ачаалахад: хуудасны хүрээнд байсан мөрийг шинэ хариугаар солино (өөр хүн хүлээн авсан нь «Шинэ»-ээс
 * арилна), түүнээс хуучин, хэрэглэгч «Цааш»-аар ачаалсан мөрүүд хэвээр.
 */
export function mergeFirstPage(old: readonly Alert[], page: AlertPage): Alert[] {
  const last = page.data.at(-1);
  const [first] = old;
  if (page.next_cursor === null || !last || !first) return page.data;
  // Нэг хуудаснаас олон шинэ анхааруулга ирсэн: завсарт нь цоорхой үлдэхгүйн тулд эхнээс нь.
  if (newerFirst(last, first) < 0) return page.data;
  return [...page.data, ...old.filter((a) => newerFirst(last, a) < 0)];
}

export function appendPage(old: readonly Alert[], page: AlertPage): Alert[] {
  const known = new Set(old.map((a) => a.id));
  return [...old, ...page.data.filter((a) => !known.has(a.id))];
}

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

/** «5 мин 20 сек» эсвэл «үргэлжилж байна». */
export function lengthText(a: Pick<Alert, 'started_at' | 'ended_at'>): string {
  if (a.ended_at === null) return 'Үргэлжилж байна';
  return durationText(Math.max(0, Date.parse(a.ended_at) - Date.parse(a.started_at)) / 1000);
}
export const speedText = (a: Pick<Alert, 'max_speed_kmh'>): string =>
  a.max_speed_kmh !== null && a.max_speed_kmh > 0 ? `дээд ${String(a.max_speed_kmh)} км/ц` : '';

export function actionText(a: Action): string {
  switch (a.type) {
    case 'acknowledged':
      return 'хүлээн авсан';
    case 'assigned':
      return `хариуцагчаар томилсон: ${a.assignee?.name ?? ''}`;
    case 'unassigned':
      return 'хариуцагчийг хассан';
    case 'commented':
      return 'тайлбар бичсэн';
  }
}

export const PERIODS = [
  { key: 'day', label: '24 цаг', days: 1 },
  { key: 'week', label: '7 хоног', days: 7 },
  { key: 'month', label: '30 хоног', days: 30 },
  { key: 'all', label: 'Бүх хугацаа', days: null },
] as const;
export type Period = (typeof PERIODS)[number]['key'];
export function periodStart(p: Period, now: number): string | undefined {
  const days = PERIODS.find((x) => x.key === p)?.days ?? null;
  return days === null ? undefined : new Date(now - days * 86_400_000).toISOString();
}
