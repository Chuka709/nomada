// Нэг машины тохиргоог бусад руу хуулах (M08, `POST /v1/units/{id}/copy-settings`).
import { localeTag, t } from '@/i18n/t';
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';
import type { Sensor } from '@/sensors/sensor-api';
import { isUnitIconKey, UNIT_COLORS, UNIT_ICONS } from '@/ui/unit-visuals';
import type { BriefUnit, Group } from './groups-api';
import { ApiUnit, UNIT_TYPES } from './unit-form';
import { type FieldDef, formatCustom, FUEL_LABEL } from './units-list';

/** API-ийн хязгаар. */
export const MAX_COPY = 500;
/** Нэг удаад машин × мэдрэгч (api: MAX_SENSOR_ROWS). */
export const MAX_SENSOR_ROWS = 2000;

export const COPY_FIELDS = [
  ['type', t('Төрөл')],
  ['make', t('Марк')],
  ['model', t('Загвар')],
  ['year', t('Он')],
  ['fuel_type', t('Түлш')],
  ['capacity_kg', t('Даац')],
  ['stop_min_minutes', t('Зогсолтын доод хугацаа')],
  ['stop_speed_kmh', t('Хөдөлгөөнгүй гэж үзэх хурд')],
  ['icon', t('Газрын зургийн дүрс')],
  ['color', t('Өнгө')],
  ['ignition_sensor', t('Асаалтын мэдрэгч')],
] as const;
export type CopyField = (typeof COPY_FIELDS)[number][0];
/** Машин бүрд өөр байж болох тул автоматаар сонгохгүй. */
const NOT_PRESELECTED: readonly CopyField[] = ['icon', 'color', 'ignition_sensor'];
/** Анхдагч хэвээр бол бусдын тохируулсныг дарахгүйн тулд сонгохгүй. */
const DEFAULTS: Partial<Record<CopyField, number>> = { stop_min_minutes: 5, stop_speed_kmh: 3 };
const CUSTOM = 'custom_fields.';
const SENSOR = 'sensors.';

export interface CopyOption {
  /** API-ийн талбар; нэмэлт талбар бол `custom_fields.<түлхүүр>`. */
  key: string;
  label: string;
  /** Эх машины утга; хоосон бол `null`, сонгож болохгүй. */
  value: string | null;
  preselect: boolean;
}

export function valueText(key: string, v: unknown, defs: readonly FieldDef[]): string {
  if (v === null || v === undefined || v === '') return t('хоосон');
  if (key.startsWith(CUSTOM)) {
    const def = defs.find((d) => d.key === key.slice(CUSTOM.length));
    return def ? formatCustom(def, v) : '—';
  }
  if (key === 'capacity_kg' && typeof v === 'number') return t('{0} тн', (v / 1000).toLocaleString(localeTag()));
  const s = typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
  if (key === 'stop_min_minutes') return t('{0} мин', s);
  if (key === 'stop_speed_kmh') return t('{0} км/ц', s);
  if (key === 'type') return UNIT_TYPES.find(([k]) => k === s)?.[1] ?? s;
  if (key === 'fuel_type') return FUEL_LABEL[s] ?? s;
  if (key === 'color') return UNIT_COLORS.find((c) => c.key === s)?.label ?? s;
  if (key === 'icon') return isUnitIconKey(s) ? UNIT_ICONS[s].label : s;
  if (key === 'ignition_sensor') return s === 'none' ? t('Холбогдоогүй') : t('Холбогдсон');
  return s;
}
export const labelOf = (key: string, defs: readonly FieldDef[]): string =>
  COPY_FIELDS.find(([k]) => k === key)?.[1] ?? defs.find((d) => `${CUSTOM}${d.key}` === key)?.label ?? key;

export function copyOptions(u: ApiUnit, defs: readonly FieldDef[]): CopyOption[] {
  const option = (key: string, label: string, v: unknown, preselect: boolean): CopyOption => {
    const empty = v === null || v === undefined || v === '';
    return { key, label, value: empty ? null : valueText(key, v, defs), preselect: preselect && !empty };
  };
  return [
    ...COPY_FIELDS.map(([k, label]) => option(k, label, u[k], !NOT_PRESELECTED.includes(k) && u[k] !== DEFAULTS[k])),
    ...defs.map((d) => option(`${CUSTOM}${d.key}`, d.label, u.custom_fields[d.key], false)),
  ];
}

export const hasTable = (s: Sensor): boolean => s.calibrations.some((c) => c.table.length > 0);
export const sensorOptions = (sensors: readonly Sensor[]): CopyOption[] =>
  sensors.map((s) => ({
    key: `${SENSOR}${s.id}`,
    label: s.name,
    value: s.sources.map((x) => x.param).join(', ') + (hasTable(s) ? t(' · тохируулгын хүснэгттэй') : ''),
    preselect: true,
  }));
export const pickedSensors = (keys: readonly string[], sensors: readonly Sensor[]): Sensor[] =>
  sensors.filter((s) => keys.includes(`${SENSOR}${s.id}`));

const PART_LABEL: Record<string, string> = {
  kind: t('төрөл'),
  unit: t('нэгж'),
  sources: t('параметр'),
  only_ignition_on: t('асаалтын нөхцөл'),
  calibrations: t('тохируулга'),
  show: t('самбарт харуулах эсэх'),
};
/** Мэдрэгчийн өөрчлөлт: «Түлш: шинээр нэмнэ». Мэдрэгч биш талбар бол null. */
export function sensorChange(
  c: { field: string; from?: unknown },
  sensors: readonly Sensor[],
  calibration: boolean,
): { name: string; text: string } | null {
  if (!c.field.startsWith(SENSOR)) return null;
  const s = sensors.find((x) => `${SENSOR}${x.id}` === c.field);
  const name = s?.name ?? t('Мэдрэгч');
  if (!Array.isArray(c.from)) {
    const bare = s !== undefined && hasTable(s) && !calibration;
    return { name, text: bare ? t('шинээр нэмнэ, хүснэгтийг нь дараа оруулна') : t('шинээр нэмнэ') };
  }
  const parts = c.from.map((p) => PART_LABEL[String(p)] ?? t('тохиргоо'));
  return { name, text: t('{0} солигдоно', parts.join(', ')) };
}

/** Сонгосон бүлэг ба дэд бүлгүүдийн машин. */
export function inGroup(units: readonly BriefUnit[], groups: readonly Group[], groupId: string): readonly BriefUnit[] {
  if (groupId === '') return units;
  const ids = new Set([groupId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const g of groups) {
      if (g.parent_id && ids.has(g.parent_id) && !ids.has(g.id)) {
        ids.add(g.id);
        grew = true;
      }
    }
  }
  return units.filter((u) => u.group_ids.some((g) => ids.has(g)));
}

export const Result = z.object({
  changed: z.array(
    z.object({
      unit_id: z.string(),
      name: z.string(),
      changes: z.array(z.object({ field: z.string(), from: z.unknown() })),
    }),
  ),
  unchanged: z.number(),
});
export type CopyResult = z.infer<typeof Result>;

export const getUnit = async (id: string, fetchFn: typeof fetch = fetch): Promise<ApiUnit> =>
  parse(ApiUnit, await call(`units/${encodeURIComponent(id)}`, {}, fetchFn));

/** Сонгосон түлхүүрүүд → API-ийн бие (хуулах, загвар хадгалах хоёр ижил). */
export const selectionBody = (keys: readonly string[], calibration: boolean) => ({
  fields: keys.filter((k) => !k.startsWith(CUSTOM) && !k.startsWith(SENSOR)),
  custom_fields: keys.filter((k) => k.startsWith(CUSTOM)).map((k) => k.slice(CUSTOM.length)),
  sensor_ids: keys.filter((k) => k.startsWith(SENSOR)).map((k) => k.slice(SENSOR.length)),
  sensor_calibration: calibration,
});

export async function copySettings(
  id: string,
  unitIds: readonly string[],
  keys: readonly string[],
  calibration: boolean,
  validateOnly: boolean,
  fetchFn: typeof fetch = fetch,
): Promise<CopyResult> {
  const body = { unit_ids: unitIds, ...selectionBody(keys, calibration), validate_only: validateOnly };
  return parse(Result, await call(`units/${encodeURIComponent(id)}/copy-settings`, json('POST', body), fetchFn));
}
