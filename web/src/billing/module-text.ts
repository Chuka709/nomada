// Модуль, үнийн нэр ба тооцоо: харилцагчийн вэб, админ вэб хоёул ашиглана (UI-гүй, тестлэгдэнэ).
import { localeTag, t } from '@/i18n/t';
export const MODULES = ['alerts', 'reports', 'delivery', 'commands', 'integration'] as const;
export type Module = (typeof MODULES)[number];
export const ITEMS = ['unit', ...MODULES] as const;
export type Item = (typeof ITEMS)[number];

export const ITEM_LABEL: Record<Item, string> = {
  unit: t('Машин#олон'),
  alerts: t('Анхааруулга'),
  reports: t('Тайлан'),
  delivery: t('Хүргэлт'),
  commands: t('Алсын удирдлага'),
  integration: t('Гадны холболт'),
};
export const ITEM_ABOUT: Record<Item, string> = {
  unit: t('Газрын зураг, явсан зам, машин, жолооч, хэрэглэгч'),
  alerts: t('Геозон, дүрэм, мэдэгдэл'),
  reports: t('Тайлан, загвар, хуваарь, PDF ба Excel'),
  delivery: t('Захиалга, маршрут, жолоочийн апп, чат'),
  commands: t('Төхөөрөмж рүү команд илгээх'),
  integration: t('API түлхүүр, webhook'),
};

export interface Price {
  basis: 'unit' | 'tenant';
  amount: number;
}
/** 1234567 → «1,234,567 ₮» */
export const money = (n: number): string => `${String(n).replace(/\B(?=(\d{3})+$)/g, ',')} ₮`;
export const BASIS_LABEL: Record<Price['basis'], string> = { unit: t('машин тутам'), tenant: t('тогтмол') };
export const priceText = (p: Price | null): string =>
  p ? `${money(p.amount)}, ${BASIS_LABEL[p.basis]}` : t('Үнэ тогтоогоогүй');
/** Энэ үнээр сард хэд болох. */
export const monthly = (p: Price, units: number): number => p.amount * (p.basis === 'unit' ? units : 1);

const inWords = (d: Date, options: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat(localeTag(), { ...options, timeZone: 'UTC' }).format(d);
const mongolian = (): boolean => localeTag().startsWith('mn');

/** `2027-01` эсвэл `2027-01-01` → «2027 оны 1-р сар», «January 2027» */
export function monthName(m: string): string {
  const [year, month] = [m.slice(0, 4), Number(m.slice(5, 7))];
  // i18n-raw: хөтчүүд монгол сарын нэрийг өөр өөрөөр бичдэг тул өөрсдөө бичнэ.
  const mn = `${year} оны ${String(month)}-р сар`;
  return mongolian() ? mn : inWords(new Date(Date.UTC(Number(year), month - 1, 1)), { year: 'numeric', month: 'long' });
}
/** Сарын 1-нд дуусна → түүний өмнөх өдөр хүртэл ажиллана: `2027-01-01` → «12-р сарын 31», «31 December». */
export function lastDay(endsOn: string): string {
  const d = new Date(`${endsOn.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  // i18n-raw
  const mn = `${String(d.getUTCMonth() + 1)}-р сарын ${String(d.getUTCDate())}`;
  return mongolian() ? mn : inWords(d, { month: 'long', day: 'numeric' });
}
