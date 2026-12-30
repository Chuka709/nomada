// Жолоочийн маягт, үнэмлэхийн хугацаа, оноолтын текст: цэвэр функцүүд.
import { localeTag, t } from '@/i18n/t';
import { dateTime, inputMs, tenantZone, userZone } from '@/ui/zone';
import { customDiff, customPayload, customValues } from '@/units/unit-form';
import type { FieldDef } from '@/units/units-list';
import { type Assigned, type Driver, EXPIRES_SOON_DAYS } from './drivers-api';

export const LICENCE_CLASSES = ['A', 'B', 'C', 'D', 'E', 'M'] as const;
const TEXTS = ['name', 'phone', 'licence_number', 'licence_expires_on', 'external_id', 'note'] as const;
type TextKey = (typeof TEXTS)[number];
export type DriverForm = Record<TextKey, string> & { classes: string[]; group: string };

export const toForm = (d: Driver | null): DriverForm => ({
  name: d?.name ?? '',
  phone: d?.phone ?? '',
  licence_number: d?.licence_number ?? '',
  licence_expires_on: d?.licence_expires_on ?? '',
  external_id: d?.external_id ?? '',
  note: d?.note ?? '',
  classes: d?.licence_classes ?? [],
  group: d?.group?.id ?? '',
});

/** Зөвхөн өөрчлөгдсөн талбар; хоосолсон нь `null`. */
export function toPatch(
  f: DriverForm,
  start: DriverForm,
  typed: Record<string, string>,
  stored: Record<string, unknown>,
  defs: readonly FieldDef[],
  isNew: boolean,
): { body: Record<string, unknown>; errors: Record<string, string> } {
  const body: Record<string, unknown> = {};
  for (const k of TEXTS) {
    const v = f[k].trim();
    if (v !== start[k]) body[k] = v === '' ? null : v;
  }
  const sorted = [...f.classes].sort();
  if (sorted.join() !== [...start.classes].sort().join()) body['licence_classes'] = sorted;
  if (f.group !== start.group) body['group_id'] = f.group === '' ? null : f.group;
  const was = customValues(stored, defs);
  const custom = customPayload({ ...was, ...typed }, defs);
  const diff = customDiff(custom.custom, isNew ? null : customPayload(was, defs).custom);
  if (Object.keys(diff).length > 0) body['custom_fields'] = diff;
  return { body, errors: f.name.trim() === '' ? { ...custom.errors, name: t('Нэр оруулна уу') } : custom.errors };
}

/** «Бат-Эрдэнэ Ганзориг» → «БГ». */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const pick = words.length > 1 ? [words[0], words[1]] : [words[0]];
  return (
    pick
      .map((w) => Array.from(w ?? '')[0] ?? '')
      .join('')
      .toLocaleUpperCase(localeTag()) || '?'
  );
}

const dayMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);
export type Expiry = { level: 'ok' | 'soon' | 'expired'; text: string };
/** Үнэмлэхийн хугацаа `now`-ийн өдрөөр (байгууллагын цагийн бүс, серверийн шүүлттэй ижил). */
export function expiryOf(day: string | null, now: Date, tz = tenantZone()): Expiry | null {
  if (!day) return null;
  const today = dateTime(now.getTime(), tz).slice(0, 10);
  const left = Math.round((dayMs(day) - dayMs(today)) / 86_400_000);
  if (left < 0) return { level: 'expired', text: t('Хугацаа дууссан') };
  if (left > EXPIRES_SOON_DAYS) return { level: 'ok', text: day };
  return { level: 'soon', text: left === 0 ? t('Өнөөдөр дуусна') : t('{0} хоног үлдсэн', String(left)) };
}

/** Оноосны дараах мэдэгдэл: хэн, аль машинаас чөлөөлөгдсөн. */
export function assignedText(a: Assigned): string {
  const head = t('{0} {1} машинд оноогдлоо.', a.driver.name, a.unit.name);
  const freed = a.replaced.filter((r) => r.driver.id !== a.driver.id).map((r) => r.driver.name);
  const left = a.replaced.filter((r) => r.driver.id === a.driver.id && r.unit.id !== a.unit.id).map((r) => r.unit.name);
  return [
    head,
    freed.length > 0 && t('Чөлөөлөгдсөн жолооч: {0}.', [...new Set(freed)].join(', ')),
    left.length > 0 && t('Өмнөх машин: {0}.', [...new Set(left)].join(', ')),
  ]
    .filter(Boolean)
    .join(' ');
}

/** `datetime-local` (хэрэглэгчийн цагаар) → UTC ISO; буруу, ирээдүй, 90 хоногоос хол бол алдааны текст. */
export function backdate(value: string, now: Date, tz = userZone()): { iso: string } | { error: string } {
  const ms = inputMs(value, tz);
  if (value === '' || Number.isNaN(ms)) return { error: t('Огноо, цаг оруулна уу') };
  if (ms > now.getTime()) return { error: t('Ирээдүйн цаг байж болохгүй') };
  if (now.getTime() - ms > 90 * 86_400_000) return { error: t('90 хоногоос өмнөх байж болохгүй') };
  return { iso: new Date(ms).toISOString() };
}
