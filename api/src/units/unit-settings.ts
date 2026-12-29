import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import type { Principal } from '../auth/principal';
import { checkCustomFields } from '../common/custom-fields';
import { fieldDefsForWrite, UNIT_FIELDS } from '../common/field-defs.controller';
import type { TenantTx } from '../db/with-tenant';
import { MAX_SENSORS } from '../sensors/sensor';
import { applySensors, MAX_SENSOR_ROWS, type PickedSensor, pickSensors } from './copy-sensors';

// Нэг машины сонгосон тохиргоог бусад руу бичих (M08): шууд хуулах (unit-copy.controller.ts), нэртэй загвар
// (unit-templates.controller.ts) хоёр ижил дүрэмтэй. Машин бүрд өөр байх зүйл (нэр, дугаар, VIN, бүлэг, төхөөрөмж) орохгүй.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const Id = z
  .string()
  .transform((v) => v.toLowerCase())
  .pipe(z.string().regex(UUID, { error: 'UUID биш' }));

/** Дараалал нь UPDATE_SQL-ийн $4…-тэй ижил. */
const COPYABLE = [
  'type', 'icon', 'color', 'ignition_sensor', 'make', 'model', 'year', 'fuel_type', 'capacity_kg', 'stop_min_minutes', 'stop_speed_kmh',
] as const;
type Copyable = (typeof COPYABLE)[number];
/** Нэг transaction-д түгжих машин. */
const MAX_UNITS = 500;

export const UnitIds = z
  .array(Id)
  .min(1, { error: 'unit_ids: машин сонгоно уу' })
  .max(MAX_UNITS, { error: `unit_ids: ${String(MAX_UNITS)}-аас ихгүй` })
  .transform((a) => [...new Set(a)]);
/** Эх машинаас юуг авах. */
export const SELECTION = {
  fields: z.array(z.enum(COPYABLE)).max(COPYABLE.length).default([]).transform((a) => [...new Set(a)]),
  custom_fields: z.array(z.string().min(1).max(40)).max(50).default([]),
  sensor_ids: z.array(Id).max(MAX_SENSORS).default([]).transform((a) => [...new Set(a)]),
  sensor_calibration: z.boolean().default(false),
};
export interface Selection {
  fields: Copyable[];
  custom_fields: string[];
  sensor_ids: string[];
  sensor_calibration: boolean;
}
export const isSelected = (b: Selection): boolean => b.fields.length + b.custom_fields.length + b.sensor_ids.length > 0;
export const NOTHING = 'fields: хуулах талбар сонгоно уу';

/** Хуулах утгууд; загварт яг энэ хэлбэрээр хадгална. */
export interface UnitSettings {
  fields: Partial<Record<Copyable, string | number>>;
  custom_fields: Record<string, unknown>;
  sensors: PickedSensor[];
  sensor_calibration: boolean;
}
export type SettingsRow = Record<Copyable, string | number | null> & {
  id: string;
  name: string;
  custom_fields: Record<string, unknown>;
};
export interface CopyView {
  /** Өөрчлөгдөх (validate_only) эсвэл өөрчлөгдсөн машинууд; `from` — өмнөх утга, мэдрэгчид `SensorChange`. */
  changed: { unit_id: string; name: string; changes: { field: string; from: unknown }[] }[];
  unchanged: number;
}

// Эх ба хүлээн авагчийг нэг дарааллаар түгжинэ: зэрэг хоёр хуулалт гацахгүй. ACL: харагдах машин.
const LOCK_SQL = `SELECT u.id::text AS id, u.name, u.type, u.icon, u.color, u.ignition_sensor, u.make, u.model, u.year,
         u.fuel_type, u.capacity_kg, u.stop_min_minutes, u.stop_speed_kmh, u.custom_fields
    FROM units u
   WHERE u.tenant_id = $1 AND u.id = ANY($3::uuid[]) AND u.status <> 'deleted'
     AND u.id IN (SELECT unit_id FROM app.visible_unit_ids($2))
   ORDER BY u.id FOR NO KEY UPDATE OF u`;
const UPDATE_SQL = `UPDATE units u SET
         type            = CASE WHEN 'type'            = ANY($3::text[]) THEN $4 ELSE u.type END,
         icon            = CASE WHEN 'icon'            = ANY($3::text[]) THEN $5 ELSE u.icon END,
         color           = CASE WHEN 'color'           = ANY($3::text[]) THEN $6 ELSE u.color END,
         ignition_sensor = CASE WHEN 'ignition_sensor' = ANY($3::text[]) THEN $7 ELSE u.ignition_sensor END,
         make            = CASE WHEN 'make'            = ANY($3::text[]) THEN $8 ELSE u.make END,
         model           = CASE WHEN 'model'           = ANY($3::text[]) THEN $9 ELSE u.model END,
         year            = CASE WHEN 'year'            = ANY($3::text[]) THEN $10::smallint ELSE u.year END,
         fuel_type       = CASE WHEN 'fuel_type'       = ANY($3::text[]) THEN $11 ELSE u.fuel_type END,
         capacity_kg     = CASE WHEN 'capacity_kg'     = ANY($3::text[]) THEN $12::integer ELSE u.capacity_kg END,
         stop_min_minutes = CASE WHEN 'stop_min_minutes' = ANY($3::text[]) THEN $13::smallint ELSE u.stop_min_minutes END,
         stop_speed_kmh  = CASE WHEN 'stop_speed_kmh'  = ANY($3::text[]) THEN $14::smallint ELSE u.stop_speed_kmh END,
         custom_fields   = u.custom_fields || $15::jsonb
   WHERE u.tenant_id = $1 AND u.id = ANY($2::uuid[])`;


export const lockUnits = (tx: TenantTx, p: Principal, ids: readonly string[]): Promise<SettingsRow[]> =>
  tx.query<SettingsRow>(LOCK_SQL, [p.tenantId, p.userId, ids]);
export function assertFound(asked: number, found: number): void {
  if (found !== asked) throw new BadRequestException(`unit_ids: ${String(asked - found)} машин олдсонгүй эсвэл харах эрхгүй`);
}

/** Түгжсэн эх машинаас сонгосныг уншина. Хоосон утга хуулбал бусдын бөглөсөн мэдээлэл чимээгүй арилна. */
export async function readSettings(tx: TenantTx, p: Principal, source: SettingsRow, b: Selection): Promise<UnitSettings> {
  const empty = [
    ...b.fields.filter((f) => source[f] === null),
    ...b.custom_fields.filter((k) => (source.custom_fields[k] ?? null) === null),
  ];
  if (empty.length > 0) throw new BadRequestException(`fields: эх машинд хоосон байна: ${empty.join(', ')}`);
  return {
    fields: Object.fromEntries(b.fields.map((f) => [f, source[f]])),
    // Тодорхойлолт өөрчлөгдсөнөөс хойш хүчингүй болсон хуучин утгыг тараахгүй.
    custom_fields: await checked(tx, p, Object.fromEntries(b.custom_fields.map((k) => [k, source.custom_fields[k]]))),
    sensors: await pickSensors(tx, p.tenantId, source.id, b.sensor_ids),
    sensor_calibration: b.sensor_calibration,
  };
}
async function checked(tx: TenantTx, p: Principal, input: Record<string, unknown>, dropUnknown = false): Promise<Record<string, unknown>> {
  if (Object.keys(input).length === 0) return {};
  const defs = await fieldDefsForWrite(tx, p.tenantId, UNIT_FIELDS);
  const known = dropUnknown ? Object.fromEntries(Object.entries(input).filter(([k]) => defs.some((d) => d.key === k))) : input;
  const r = checkCustomFields(defs, known);
  if ('errors' in r) throw new BadRequestException(r.errors.join('; '));
  return r.set;
}

/** Түгжсэн машинуудад бичнэ. `stored` бол загвар хадгалснаас хойш устсан нэмэлт талбарыг алгасна. */
export async function applySettings(
  tx: TenantTx,
  p: Principal,
  s: UnitSettings,
  targets: readonly SettingsRow[],
  o: { write: boolean; stored: boolean },
): Promise<CopyView> {
  if (targets.length * s.sensors.length > MAX_SENSOR_ROWS) {
    throw new BadRequestException(`sensor_ids: нэг удаад машин × мэдрэгч ${String(MAX_SENSOR_ROWS)}-аас ихгүй байна`);
  }
  const custom = o.stored ? await checked(tx, p, s.custom_fields, true) : s.custom_fields;
  const fields = COPYABLE.filter((f) => s.fields[f] !== undefined);
  const sensors = await applySensors(tx, p.tenantId, s.sensors, targets, { calibration: s.sensor_calibration, write: o.write });
  const changed: CopyView['changed'] = [];
  const own: string[] = [];
  for (const t of targets) {
    const mine = [
      ...fields.filter((f) => t[f] !== s.fields[f]).map((f) => ({ field: f, from: t[f] })),
      ...Object.entries(custom)
        .filter(([k, v]) => t.custom_fields[k] !== v)
        .map(([k]) => ({ field: `custom_fields.${k}`, from: t.custom_fields[k] ?? null })),
    ];
    if (mine.length > 0) own.push(t.id);
    const changes = [...mine, ...(sensors.get(t.id) ?? [])];
    if (changes.length > 0) changed.push({ unit_id: t.id, name: t.name, changes });
  }
  changed.sort((x, y) => x.name.localeCompare(y.name, 'mn', { numeric: true }));
  // Зөвхөн мэдрэгч нь өөрчлөгдсөн машины мөрийг хөндөхгүй.
  if (o.write && own.length > 0) {
    await tx.query(UPDATE_SQL, [p.tenantId, own, fields, ...COPYABLE.map((f) => s.fields[f] ?? null), JSON.stringify(custom)]);
  }
  return { changed, unchanged: targets.length - changed.length };
}
