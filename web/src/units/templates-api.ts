// Машины нэртэй загвар (M08, `/v1/unit-templates`).
import { t as tr } from '@/i18n/t';
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';
import { Sensor } from '@/sensors/sensor-api';
import {
  COPY_FIELDS,
  type CopyOption,
  type CopyResult,
  hasTable,
  labelOf,
  Result,
  selectionBody,
  valueText,
} from './copy-api';
import type { FieldDef } from './units-list';

const Content = z.object({
  fields: z.record(z.string(), z.unknown()),
  custom_fields: z.record(z.string(), z.unknown()),
  sensors: z.array(Sensor),
  sensor_calibration: z.boolean(),
});
export type TemplateContent = z.infer<typeof Content>;
const Template = z.object({
  id: z.string(),
  name: z.string(),
  version: z.number(),
  content: Content,
  units_total: z.number(),
  units_outdated: z.number(),
  updated_at: z.string(),
});
export type UnitTemplate = z.infer<typeof Template>;
const Detail = Template.extend({ units: z.array(z.object({ unit_id: z.string(), version: z.number() })) });
export type UnitTemplateDetail = z.infer<typeof Detail>;

const path = (id: string) => `unit-templates/${encodeURIComponent(id)}`;

export const listTemplates = async (fetchFn: typeof fetch = fetch): Promise<UnitTemplate[]> =>
  parse(z.object({ data: z.array(Template) }), await call('unit-templates', {}, fetchFn)).data;
export const getTemplate = async (id: string, fetchFn: typeof fetch = fetch): Promise<UnitTemplateDetail> =>
  parse(Detail, await call(path(id), {}, fetchFn));
export const renameTemplate = async (
  t: UnitTemplate,
  name: string,
  fetchFn: typeof fetch = fetch,
): Promise<UnitTemplate> =>
  parse(Template, await call(path(t.id), json('PATCH', { version: t.version, name }), fetchFn));
export const deleteTemplate = async (id: string, fetchFn: typeof fetch = fetch): Promise<void> => {
  await call(path(id), { method: 'DELETE' }, fetchFn);
};
/** Шинэ (`into` нь нэр) эсвэл одоо байгаа загварын агуулгыг машинаас авна. */
export async function saveTemplate(
  into: string | UnitTemplate,
  unitId: string,
  keys: readonly string[],
  calibration: boolean,
  fetchFn: typeof fetch = fetch,
): Promise<UnitTemplate> {
  const from = { unit_id: unitId, ...selectionBody(keys, calibration) };
  const res =
    typeof into === 'string'
      ? await call('unit-templates', json('POST', { name: into, from }), fetchFn)
      : await call(path(into.id), json('PATCH', { version: into.version, from }), fetchFn);
  return parse(Template, res);
}
export const applyTemplate = async (
  t: UnitTemplate,
  unitIds: readonly string[],
  validateOnly: boolean,
  fetchFn: typeof fetch = fetch,
): Promise<CopyResult> =>
  parse(
    Result,
    await call(
      `${path(t.id)}/apply`,
      json('POST', { version: t.version, unit_ids: unitIds, validate_only: validateOnly }),
      fetchFn,
    ),
  );

/** Загварын агуулга: талбар бүр утгатайгаа. Устсан нэмэлт талбар орохгүй (хэрэглэхэд ч алгасна). */
export function contentOptions(c: TemplateContent, defs: readonly FieldDef[]): CopyOption[] {
  const custom = defs.filter((d) => c.custom_fields[d.key] !== undefined);
  return [
    ...COPY_FIELDS.filter(([k]) => c.fields[k] !== undefined).map(([k, label]) => ({
      key: k,
      label: label,
      value: valueText(k, c.fields[k], defs),
      preselect: true,
    })),
    ...custom.map((d) => ({
      key: `custom_fields.${d.key}`,
      label: d.label,
      value: valueText(`custom_fields.${d.key}`, c.custom_fields[d.key], defs),
      preselect: true,
    })),
    ...c.sensors.map((s) => ({
      key: `sensors.${s.id}`,
      label: tr('Мэдрэгч: {0}', s.name),
      value:
        s.sources.map((x) => x.param).join(', ') +
        (hasTable(s)
          ? c.sensor_calibration
            ? tr(' · тохируулгын хүснэгттэй')
            : tr(' · хүснэгтийг машин бүрд оруулна')
          : ''),
      preselect: true,
    })),
  ];
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Одоогийн сонголтоор солиход загвараас хасагдах зүйлсийн нэр. Мэдрэгчийг нэрээр нь таниулна. */
export function droppedFrom(
  c: TemplateContent,
  keys: readonly string[],
  sensors: readonly Sensor[],
  defs: readonly FieldDef[],
): string[] {
  const names = sensors.filter((s) => keys.includes(`sensors.${s.id}`)).map((s) => s.name);
  return [
    ...COPY_FIELDS.filter(([k]) => c.fields[k] !== undefined && !keys.includes(k)).map(([, label]) => label),
    ...Object.keys(c.custom_fields)
      .filter((k) => defs.some((d) => d.key === k) && !keys.includes(`custom_fields.${k}`))
      .map((k) => labelOf(`custom_fields.${k}`, defs)),
    ...c.sensors.filter((s) => !names.some((n) => same(n, s.name))).map((s) => s.name),
  ];
}
