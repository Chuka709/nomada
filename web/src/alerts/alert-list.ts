// Төвийн жагсаалтын тооцоо, текст (UI-гүй, тестлэгдэнэ).
import { t } from '@/i18n/t';
import { valueText } from '@/sensors/sensor-form';
import { localUnit, speedText as speed } from '@/ui/units';
import type { AlertGroup, AlertGroupPage } from './alert-groups-api';
import type { Action } from './alert-detail-api';
import type { Alert, AlertSensor } from './alerts-api';
import { dateTime, userZone } from '@/ui/zone';
import { durationText } from './rule-form';

export { clock, whenText } from '@/ui/when';

/** Эрэмбэ: API-тай ижил — сүүлийнх нь мэдэгдсэн цаг, дараа нь id, шинэ нь эхэнд. */
const newerFirst = ({ latest: a }: AlertGroup, { latest: b }: AlertGroup): number =>
  Date.parse(b.fired_at) - Date.parse(a.fired_at) || (a.id === b.id ? 0 : a.id < b.id ? 1 : -1);

/** Шинэ анхааруулга нэмэгдэхэд ч хэвээр: сонголт, дэлгэсэн мөр үүгээр хадгалагдана. */
export const groupKey = ({ latest: a }: AlertGroup): string =>
  a.route_id
    ? a.id
    : [a.unit.id, a.rule_id, a.severity, dateTime(Date.parse(a.fired_at), userZone()).slice(0, 10)].join();

/**
 * Эхний хуудсыг дахин ачаалахад: хуудасны хүрээнд байсан мөрийг шинэ хариугаар солино (өөр хүн хүлээн авсан нь «Шинэ»-ээс
 * арилна), түүнээс хуучин, хэрэглэгч «Цааш»-аар ачаалсан мөрүүд хэвээр.
 */
export function mergeFirstPage(old: readonly AlertGroup[], page: AlertGroupPage): AlertGroup[] {
  const last = page.data.at(-1);
  const [first] = old;
  if (page.next_cursor === null || !last || !first) return page.data;
  // Нэг хуудаснаас олон шинэ анхааруулга ирсэн: завсарт нь цоорхой үлдэхгүйн тулд эхнээс нь.
  if (newerFirst(last, first) < 0) return page.data;
  const known = new Set(page.data.map(groupKey));
  return [...page.data, ...old.filter((g) => newerFirst(last, g) < 0 && !known.has(groupKey(g)))];
}

export function appendPage(old: readonly AlertGroup[], page: AlertGroupPage): AlertGroup[] {
  const known = new Set(old.map(groupKey));
  return [...old, ...page.data.filter((g) => !known.has(groupKey(g)))];
}

/** «5 мин 20 сек» эсвэл «үргэлжилж байна». */
export function lengthText(a: Pick<Alert, 'started_at' | 'ended_at'>): string {
  if (a.ended_at === null) return t('Үргэлжилж байна');
  return durationText(Math.max(0, Date.parse(a.ended_at) - Date.parse(a.started_at)) / 1000);
}
export const speedText = (a: Pick<Alert, 'max_speed_kmh'>): string =>
  a.max_speed_kmh !== null && a.max_speed_kmh > 0 ? t('дээд {0}', speed(a.max_speed_kmh)) : '';

/** Мэдрэгчийн нэгж литр, км бол хэрэглэгчийн сонгосон руу. */
const local = (s: AlertSensor): AlertSensor => {
  const { unit, factor } = localUnit(s.unit);
  return factor === 1 ? s : { ...s, unit, value: s.value * factor, limit: s.limit * factor };
};
/** «21.4 В». Тоймлоход хязгаартайгаа ижил харагдвал нарийвчилна: «21.996 В». */
export function sensorValue(raw: AlertSensor): string {
  const s = local(raw);
  const text = valueText(s.value, s);
  if (s.kind === 'digital' || s.value === s.limit || text !== valueText(s.limit, s)) return text;
  return `${String(Number(s.value.toFixed(6))).replace('-', '−')}${s.unit ? ` ${s.unit}` : ''}`;
}
export const sensorsText = (a: { sensors: readonly AlertSensor[] }): string =>
  a.sensors.map((s) => `${s.name}: ${s.kind === 'digital' ? sensorValue(s).toLowerCase() : sensorValue(s)}`).join(', ');
/** «хамгийн бага нь, хязгаар 22 В». Үргэлжилж байхад дараагийн утга мэдэгдэхгүй: «мэдэгдэх үед». */
export function sensorLimit(s: AlertSensor, ended: boolean): string {
  if (s.kind === 'digital') return '';
  const which = !ended ? t('мэдэгдэх үед') : s.op === 'above' ? t('хамгийн их нь') : t('хамгийн бага нь');
  return t('{0}, хязгаар {1}', which, valueText(local(s).limit, local(s)));
}

export function actionText(a: Action): string {
  switch (a.type) {
    case 'acknowledged':
      return t('хүлээн авсан');
    case 'assigned':
      return t('хариуцагчаар томилсон: {0}', a.assignee?.name ?? '');
    case 'unassigned':
      return t('хариуцагчийг хассан');
    case 'commented':
      if (a.step_done === null) return t('тайлбар бичсэн');
      return a.step_done ? t('алхам хийсэн') : t('алхмын тэмдэглэгээг авсан');
  }
}

export const PERIODS = [
  { key: 'day', label: t('24 цаг'), days: 1 },
  { key: 'week', label: t('7 хоног'), days: 7 },
  { key: 'month', label: t('30 хоног'), days: 30 },
  { key: 'all', label: t('Бүх хугацаа'), days: null },
] as const;
export type Period = (typeof PERIODS)[number]['key'];
export function periodStart(p: Period, now: number): string | undefined {
  const days = PERIODS.find((x) => x.key === p)?.days ?? null;
  return days === null ? undefined : new Date(now - days * 86_400_000).toISOString();
}
