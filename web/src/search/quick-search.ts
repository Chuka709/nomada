// Нэг хайлтын цэвэр хэсэг: тааруулах дүрэм, хуудасны жагсаалт.
import type { Module } from '@/billing/module-text';
import { t } from '@/i18n/t';
import { SETTINGS_NAV } from '@/settings/SettingsNav';
import { NAV } from '@/shell/TopBar';
import { fold } from './fold';

export interface Hit {
  key: string;
  label: string;
  note: string;
  href: string;
  /** Нэр, дугаар нь бичсэнтэй яг ижил: бүлэг нь түрүүнд гарна. */
  exact?: boolean;
}
/** Яг таарсан бүлэг эхэнд, бусад нь байрандаа. */
export const exactFirst = <T extends { hits: readonly Hit[] }>(groups: readonly T[]): T[] => {
  const has = (g: T): boolean => g.hits.some((h) => h.exact);
  return [...groups.filter(has), ...groups.filter((g) => !has(g))];
};

/** Эхлэл нь таарсан нь түрүүнд, дараа нь дотроо агуулсан; тэнцвэл ирсэн дарааллаар. */
export function best<T>(
  list: readonly T[],
  q: string,
  words: (x: T) => (string | null | undefined)[],
  max: number,
): T[] {
  const want = fold(q);
  if (want === '') return [];
  const rank = (x: T): number => {
    const all = words(x).map((w) => fold(w ?? ''));
    if (all.some((w) => w.startsWith(want))) return 0;
    return all.some((w) => w.includes(want)) ? 1 : 2;
  };
  return list
    .map((x, i) => ({ x, i, r: rank(x) }))
    .filter((e) => e.r < 2)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .slice(0, max)
    .map((e) => e.x);
}

interface PageItem extends Hit {
  module?: Module;
}
const page = (href: string, label: string, note = '', module?: Module): PageItem => ({
  key: href,
  label,
  note,
  href,
  ...(module ? { module } : {}),
});
/** Дээд цэсэнд байхгүй хуудсууд ч орно. */
export const PAGES: readonly PageItem[] = [
  ...NAV.map((n) => page(n.href, n.label, '', n.module)),
  page('/alerts', t('Анхааруулга'), '', 'alerts'),
  page('/chat', t('Чат'), '', 'delivery'),
  page('/map/moment', t('Цаг ухраах'), t('Газрын зураг')),
  page('/map/who', t('Энд хэн байсан бэ'), t('Газрын зураг')),
  page('/units/silent', t('Мэдээлэл ирээгүй'), t('Машинууд')),
  page('/units/network', t('Сүлжээ'), t('Машинууд')),
  page('/units/documents', t('Баримт бичиг'), t('Машинууд')),
  page('/units/maintenance', t('Засвар үйлчилгээ'), t('Машинууд')),
  page('/units/archived', t('Архив'), t('Машинууд')),
  page('/units/import', t('Файлаас оруулах'), t('Машинууд')),
  page('/reports/schedules', t('Хуваарь'), t('Тайлан'), 'reports'),
  page('/support/help', t('Тусламж')),
  ...SETTINGS_NAV.flatMap((g) => g.items.map((i) => page(i.href, i.label, t('Тохиргоо'), i.module))),
];
/** Унтраалттай модулийнхыг харуулахгүй. Хоосон хайлтад дээд цэсийнх. */
export function findPages(q: string, modules: readonly string[] | null, max: number): Hit[] {
  const list = PAGES.filter((p) => !p.module || !modules || modules.includes(p.module));
  return fold(q) === '' ? list.slice(0, NAV.length) : best(list, q, (p) => [p.label], max);
}
