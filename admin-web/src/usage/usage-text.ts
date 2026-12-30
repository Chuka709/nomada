// Хэрэглээний нэр, тооцоо.
import type { Counts, UsageTenant } from './usage-api';

export const RANGES = [7, 30, 90] as const;

export const alerts = (c: Counts): number => c.alert_emails + c.alert_telegrams + c.alert_pushes + c.webhooks;

export const METRICS = [
  { key: 'messages', label: 'Мессеж', of: (c: Counts) => c.messages },
  { key: 'reports', label: 'Тайлан', of: (c: Counts) => c.reports },
  { key: 'api', label: 'API хүсэлт', of: (c: Counts) => c.api_requests },
  { key: 'alerts', label: 'Мэдэгдэл', of: alerts },
] as const;
export type Metric = (typeof METRICS)[number]['key'];

/** Идэвхтэй нэг машин өдөрт дунджаар хэдэн мессеж илгээснийг. Мессежгүй бол null. */
export const perUnitDay = (t: UsageTenant): number | null =>
  t.unit_days > 0 ? Math.round(t.messages / t.unit_days) : null;

const HEAVY = 3;
/** Цөөн байгууллагын голч хэтэрхий хэлбэлзэнэ. */
const ENOUGH = 4;
/** Нэг машинд ногдох мессеж нь голчоос 3 дахин их байгууллагууд: төхөөрөмжийн тохиргоо, эсвэл дахин илгээлтийг шалгана. */
export function heavyTenants(items: readonly UsageTenant[]): Set<string> {
  const rates = items.flatMap((t) => perUnitDay(t) ?? []).sort((a, b) => a - b);
  const [a, b] = [rates[Math.ceil(rates.length / 2) - 1], rates[Math.floor(rates.length / 2)]];
  if (rates.length < ENOUGH || a === undefined || b === undefined) return new Set();
  const middle = (a + b) / 2;
  return new Set(items.filter((t) => (perUnitDay(t) ?? 0) > middle * HEAVY).map((t) => t.tenant_id));
}

export type SortKey = Metric | 'rate';
export function sortTenants(items: readonly UsageTenant[], by: SortKey): UsageTenant[] {
  const value = (t: UsageTenant): number =>
    by === 'rate' ? (perUnitDay(t) ?? -1) : (METRICS.find((m) => m.key === by)?.of(t) ?? 0);
  return [...items].sort((x, y) => value(y) - value(x) || x.name.localeCompare(y.name, 'mn'));
}
