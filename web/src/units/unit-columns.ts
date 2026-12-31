// Машины хүснэгтийн багана: сонголт, эрэмбийн утга. Сонголт энэ хөтчид хадгалагдана.
import { localeTag, t } from '@/i18n/t';
import { z } from 'zod';
import { LIST_COLUMNS } from './unit-fields-api';
import { ATTENTION, type FieldDef, FUEL_LABEL, type UnitRow } from './units-list';

export interface Column {
  id: string;
  label: string;
  /** Нэмэлт талбар бол. */
  field?: FieldDef;
}
export interface Sort {
  id: string;
  desc: boolean;
}
export const BY_NAME: Sort = { id: 'name', desc: false };

/** Нэрээс бусад, дэлгэц дээрх дарааллаар. */
export const columnsOf = (fields: readonly FieldDef[]): Column[] => [
  { id: 'status', label: t('Төлөв') },
  { id: 'model', label: t('Марк, загвар') },
  { id: 'year', label: t('Он') },
  { id: 'fuel', label: t('Түлш') },
  ...fields.map((field) => ({ id: `f:${field.key}`, label: field.label, field })),
  { id: 'seen', label: t('Сүүлийн мессеж') },
];
export const modelOf = (r: UnitRow): string => [r.rec.make, r.rec.model].filter(Boolean).join(' ');

/** Эрэмбэлэх утга; хоосон бол null. */
function valueOf(c: Column, r: UnitRow, now: number): string | number | null {
  switch (c.id) {
    case 'status':
      return ATTENTION[r.status];
    case 'model':
      return modelOf(r) || null;
    case 'year':
      return r.rec.year ?? null;
    case 'fuel':
      return r.rec.fuel_type ? (FUEL_LABEL[r.rec.fuel_type] ?? r.rec.fuel_type) : null;
    // Минутаар: секунд тутмын мессежид мөрүүд үсрэхгүй.
    case 'seen':
      return r.lastSeen === null ? null : Math.max(0, Math.floor((now - r.lastSeen) / 60_000));
    default: {
      const v = c.field && r.rec.custom_fields?.[c.field.key];
      if (typeof v === 'boolean') return v ? 0 : 1;
      return typeof v === 'number' || (typeof v === 'string' && v !== '') ? v : null;
    }
  }
}

/** `rows` нэрээр эрэмбэлэгдсэн ирнэ: тэнцвэл нэрээр. Хоосон утга хоёр чиглэлд хоёуланд нь сүүлд. */
export function sortUnits(rows: readonly UnitRow[], sort: Sort, columns: readonly Column[], now: number): UnitRow[] {
  const col = columns.find((c) => c.id === sort.id);
  if (!col) return sort.desc && sort.id === 'name' ? [...rows].reverse() : [...rows];
  const coll = new Intl.Collator(localeTag(), { numeric: true, sensitivity: 'base' });
  return rows
    .map((r) => ({ r, v: valueOf(col, r, now) }))
    .sort((a, b) => {
      if (a.v === null || b.v === null) return Number(a.v === null) - Number(b.v === null);
      const d = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : coll.compare(String(a.v), String(b.v));
      return sort.desc ? -d : d;
    })
    .map((x) => x.r);
}

/** Нэг ч машинд утгагүй багана. Төлөв, сүүлийн мессеж үргэлж утгатай. */
export const isEmpty = (c: Column, rows: readonly UnitRow[]): boolean =>
  c.id !== 'status' && c.id !== 'seen' && rows.every((r) => valueOf(c, r, 0) === null);

/** Сонгоогүй бол: утгатай багана, нэмэлт талбараас эхний хэд нь. */
export function shownColumns(
  all: readonly Column[],
  chosen: readonly string[] | null,
  rows: readonly UnitRow[],
): Column[] {
  if (chosen) return all.filter((c) => chosen.includes(c.id));
  let fields = 0;
  return all.filter((c) => {
    if (isEmpty(c, rows)) return false;
    if (c.field) fields += 1;
    return !c.field || fields <= LIST_COLUMNS;
  });
}

const KEY = 'nomada.units.columns';
const Saved = z.array(z.string().max(100)).max(200);
export function savedColumns(): string[] | null {
  try {
    return Saved.safeParse(JSON.parse(window.localStorage.getItem(KEY) ?? 'null')).data ?? null;
  } catch {
    return null;
  }
}
export function saveColumns(ids: readonly string[] | null): void {
  try {
    if (ids) window.localStorage.setItem(KEY, JSON.stringify(ids));
    else window.localStorage.removeItem(KEY);
  } catch {
    // Хадгалах боломжгүй хөтөч: сонголт хуудас хаах хүртэл үйлчилнэ.
  }
}
