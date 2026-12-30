// Модуль, үнийн нэр ба тооцоо: харилцагчийн вэб, админ вэб хоёул ашиглана (UI-гүй, тестлэгдэнэ).
import { t } from '@/i18n/t';
export const MODULES = ['alerts', 'reports', 'delivery', 'commands', 'integration'] as const;
export type Module = (typeof MODULES)[number];
export const ITEMS = ['unit', ...MODULES] as const;
export type Item = (typeof ITEMS)[number];

export const ITEM_LABEL: Record<Item, string> = {
  unit: t('Машин'),
  alerts: t('Анхааруулга'),
  reports: t('Тайлан'),
  delivery: t('Хүргэлт'),
  commands: t('Алсын удирдлага'),
  integration: t('Гадны холболт'),
};
export const ITEM_ABOUT: Record<Item, string> = {
  unit: 'Газрын зураг, явсан зам, машин, жолооч, хэрэглэгч',
  alerts: 'Геозон, дүрэм, мэдэгдэл',
  reports: 'Тайлан, загвар, хуваарь, PDF ба Excel',
  delivery: 'Захиалга, маршрут, жолоочийн апп, чат',
  commands: 'Төхөөрөмж рүү команд илгээх',
  integration: 'API түлхүүр, webhook',
};

export interface Price {
  basis: 'unit' | 'tenant';
  amount: number;
}
/** 1234567 → «1,234,567 ₮» */
export const money = (n: number): string => `${String(n).replace(/\B(?=(\d{3})+$)/g, ',')} ₮`;
export const BASIS_LABEL: Record<Price['basis'], string> = { unit: 'машин тутам', tenant: 'тогтмол' };
export const priceText = (p: Price | null): string =>
  p ? `${money(p.amount)}, ${BASIS_LABEL[p.basis]}` : 'Үнэ тогтоогоогүй';
/** Энэ үнээр сард хэд болох. */
export const monthly = (p: Price, units: number): number => p.amount * (p.basis === 'unit' ? units : 1);

/** `2027-01` эсвэл `2027-01-01` → «2027 оны 1-р сар» */
export const monthName = (m: string): string => `${m.slice(0, 4)} оны ${String(Number(m.slice(5, 7)))}-р сар`;
/** Сарын 1-нд дуусна → түүний өмнөх өдөр хүртэл ажиллана: `2027-01-01` → «12-р сарын 31». */
export function lastDay(endsOn: string): string {
  const d = new Date(`${endsOn.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return `${String(d.getUTCMonth() + 1)}-р сарын ${String(d.getUTCDate())}`;
}
