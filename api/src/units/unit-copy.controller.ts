import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { checkCustomFields } from '../common/custom-fields';
import { fieldDefsForWrite, UNIT_FIELDS } from '../common/field-defs.controller';
import { DatabaseService } from '../db/database.service';
import { MAX_SENSORS } from '../sensors/sensor';
import { copySensors, MAX_SENSOR_ROWS } from './copy-sensors';

// OpenAPI `copyUnitSettings` (M08): нэг машины тохиргоог бусад руу. Машин бүрд өөр байх зүйл (нэр, дугаар, VIN, бүлэг,
// төхөөрөмж) энд байхгүй. Мэдрэгчийг нэрээр нь тааруулна (copy-sensors.ts, ADR-0025 §7).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const Id = z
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

const CopyBody = z
  .strictObject({
    unit_ids: z
      .array(Id)
      .min(1, { error: 'unit_ids: машин сонгоно уу' })
      .max(MAX_UNITS, { error: `unit_ids: ${String(MAX_UNITS)}-аас ихгүй` })
      .transform((a) => [...new Set(a)]),
    fields: z.array(z.enum(COPYABLE)).max(COPYABLE.length).default([]),
    custom_fields: z.array(z.string().min(1).max(40)).max(50).default([]),
    sensor_ids: z.array(Id).max(MAX_SENSORS).default([]).transform((a) => [...new Set(a)]),
    sensor_calibration: z.boolean().default(false),
    validate_only: z.boolean().default(false),
  })
  .refine((b) => b.fields.length + b.custom_fields.length + b.sensor_ids.length > 0, { error: 'fields: хуулах талбар сонгоно уу' })
  .refine((b) => b.unit_ids.length * b.sensor_ids.length <= MAX_SENSOR_ROWS, {
    error: `sensor_ids: нэг удаад машин × мэдрэгч ${String(MAX_SENSOR_ROWS)}-аас ихгүй байна`,
  });

type Row = Record<Copyable, string | number | null> & {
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

@Controller('v1/units')
export class UnitCopyController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Post(':unit_id/copy-settings')
  @HttpCode(200)
  async copy(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Body() body: unknown,
  ): Promise<CopyView> {
    if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
    const id = Id.safeParse(unitParam);
    if (!id.success) throw new BadRequestException('unit_id: UUID биш');
    const parsed = CopyBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.message).join('; '));
    const b = parsed.data;
    if (b.unit_ids.includes(id.data)) throw new BadRequestException('unit_ids: эх машин өөрөө орсон байна');

    return this.db.withTenant(p.tenantId, async (tx) => {
      const rows = await tx.query<Row>(LOCK_SQL, [p.tenantId, p.userId, [id.data, ...b.unit_ids]]);
      const source = rows.find((r) => r.id === id.data);
      if (!source) throw new NotFoundException();
      const targets = rows.filter((r) => r !== source);
      if (targets.length !== b.unit_ids.length) {
        const lost = b.unit_ids.length - targets.length;
        throw new BadRequestException(`unit_ids: ${String(lost)} машин олдсонгүй эсвэл харах эрхгүй`);
      }
      // Хоосон утга хуулбал бусдын бөглөсөн мэдээлэл чимээгүй арилна.
      const empty = [
        ...b.fields.filter((f) => source[f] === null),
        ...b.custom_fields.filter((k) => (source.custom_fields[k] ?? null) === null),
      ];
      if (empty.length > 0) throw new BadRequestException(`fields: эх машинд хоосон байна: ${empty.join(', ')}`);
      let custom: Record<string, unknown> = {};
      if (b.custom_fields.length > 0) {
        // Тодорхойлолт өөрчлөгдсөнөөс хойш хүчингүй болсон хуучин утгыг тараахгүй.
        const input = Object.fromEntries(b.custom_fields.map((k) => [k, source.custom_fields[k]]));
        const checked = checkCustomFields(await fieldDefsForWrite(tx, p.tenantId, UNIT_FIELDS), input);
        if ('errors' in checked) throw new BadRequestException(checked.errors.join('; '));
        custom = checked.set;
      }
      const sensors = await copySensors(tx, p.tenantId, source.id, targets, {
        ids: b.sensor_ids, calibration: b.sensor_calibration, write: !b.validate_only,
      });
      const changed: CopyView['changed'] = [];
      const own: string[] = [];
      for (const t of targets) {
        const fields = [
          ...b.fields.filter((f) => t[f] !== source[f]).map((f) => ({ field: f, from: t[f] })),
          ...Object.entries(custom)
            .filter(([k, v]) => t.custom_fields[k] !== v)
            .map(([k]) => ({ field: `custom_fields.${k}`, from: t.custom_fields[k] ?? null })),
        ];
        if (fields.length > 0) own.push(t.id);
        const changes = [...fields, ...(sensors.get(t.id) ?? [])];
        if (changes.length > 0) changed.push({ unit_id: t.id, name: t.name, changes });
      }
      changed.sort((x, y) => x.name.localeCompare(y.name, 'mn', { numeric: true }));
      // Зөвхөн мэдрэгч нь өөрчлөгдсөн машины мөрийг хөндөхгүй.
      if (!b.validate_only && own.length > 0) {
        await tx.query(UPDATE_SQL, [
          p.tenantId,
          own,
          b.fields,
          ...COPYABLE.map((f) => source[f]),
          JSON.stringify(custom),
        ]);
      }
      return { changed, unchanged: targets.length - changed.length };
    });
  }
}
