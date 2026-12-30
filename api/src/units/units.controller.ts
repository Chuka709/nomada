import {
  BadRequestException,
  Body,
  Controller,
  ConflictException,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { AllowApiKey, reads } from '../auth/api-key';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { parseBatch } from '../common/batch';
import { checkCustomFields, customFieldsInput } from '../common/custom-fields';
import { fieldDefsForWrite, UNIT_FIELDS } from '../common/field-defs.controller';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { BatchDevice } from '../devices/devices.controller';
import {
  FUEL_TYPES,
  IGNITION_SENSORS,
  type IgnitionSensor,
  UNIT_COLOR_KEYS,
  UNIT_ICON_KEYS,
  UNIT_TYPES,
} from './appearance';
import { canonicalTags, tagList, tagText } from './unit-tags';
import { type BatchView, DryRun, writeUnits } from './units-batch';

// OpenAPI `listUnits` / `getUnit` (M01, M09): хэрэглэгчийн харах эрхтэй машинууд (app.visible_unit_ids — ACL-ийн
// ганц тодорхойлолт). Устгасан (сагсанд) машин гарахгүй. Эрх — `positions.view` (газрын зураг харж буй хүн
// машинуудын нэрийг харна). Хуудаслалт keyset (updated_at, id) — `updated_since`-ээр синк хийхэд тогтвортой.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FIELDS = [
  'id',
  'external_id',
  'name',
  'plate_number',
  'vin',
  'type',
  'icon',
  'color',
  'ignition_sensor',
  'make',
  'model',
  'year',
  'fuel_type',
  'capacity_kg',
  'stop_min_minutes',
  'stop_speed_kmh',
  'active',
  'group_ids',
  'tags',
  'custom_fields',
  'created_at',
  'updated_at',
] as const;
type Field = (typeof FIELDS)[number];

export interface UnitView {
  id: string;
  external_id: string | null;
  name: string;
  plate_number: string | null;
  vin: string | null;
  type: string;
  icon: string | null;
  color: string | null;
  ignition_sensor: IgnitionSensor;
  make: string | null;
  model: string | null;
  year: number | null;
  fuel_type: string | null;
  capacity_kg: number | null;
  stop_min_minutes: number;
  stop_speed_kmh: number;
  active: boolean;
  group_ids: string[];
  tags: string[];
  custom_fields: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

interface Row {
  id: string;
  external_id: string | null;
  name: string;
  plate_number: string | null;
  vin: string | null;
  type: string;
  icon: string | null;
  color: string | null;
  ignition_sensor: IgnitionSensor;
  make: string | null;
  model: string | null;
  year: number | null;
  fuel_type: string | null;
  capacity_kg: number | null;
  stop_min_minutes: number;
  stop_speed_kmh: number;
  status: string;
  group_ids: string[];
  tags: string[];
  custom_fields: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
  /** updated_at-ийн бүрэн нарийвчлал (микросекунд) — cursor-т. */
  updated_ts: string;
}

const uuidParam = z
  .string()
  .transform((v) => v.toLowerCase())
  .pipe(z.string().regex(UUID));

const fieldsParam = z
  .string()
  .max(512)
  .transform((v, ctx) => {
    const list = v
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s !== '');
    const bad = list.filter((f) => !(FIELDS as readonly string[]).includes(f));
    if (bad.length > 0) {
      ctx.addIssue({ code: 'custom', message: `fields: үл мэдэгдэх ${bad.join(', ')}` });
      return z.NEVER;
    }
    return list as Field[];
  });

const ListQuery = z.object({
  group_id: uuidParam.optional(),
  tag: tagText.optional(),
  updated_since: z.iso.datetime({ offset: true }).optional(),
  external_id: z.string().min(1).max(128).optional(),
  fields: fieldsParam.optional(),
  after: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});

const GetQuery = z.object({ fields: fieldsParam.optional() });
/** `fields`-ээс үл хамааран `id` үргэлж гарна. */
export const UNIT_READS = reads('units', (u: UnitView) => u.id);

// OpenAPI `updateUnit`: өгсөн талбарыг л өөрчилнө; null — арилгана (name, type, ignition_sensor, stop_*-оос бусад).
const UNIT_SHAPE = {
    name: z.string().trim().min(1).max(200),
    plate_number: z.string().trim().min(1).max(20).nullable(),
    vin: z.string().trim().min(1).max(17).nullable(),
    type: z.enum(UNIT_TYPES),
    icon: z.enum(UNIT_ICON_KEYS).nullable(),
    color: z.enum(UNIT_COLOR_KEYS).nullable(),
    ignition_sensor: z.enum(IGNITION_SENSORS),
    make: z.string().trim().min(1).max(64).nullable(),
    model: z.string().trim().min(1).max(64).nullable(),
    year: z.number().int().min(1950).max(2100).nullable(),
    fuel_type: z.enum(FUEL_TYPES).nullable(),
    capacity_kg: z.number().int().min(0).max(200000).nullable(),
    stop_min_minutes: z.number().int().min(1).max(120),
    stop_speed_kmh: z.number().int().min(1).max(10),
    // Нэмэлт талбар: өгсөн түлхүүрүүдийг л солино (бусад хэвээр), null — арилгана. Утгыг тодорхойлолттой тулгана.
    custom_fields: customFieldsInput,
    tags: tagList,
};
const groupIds = z
  .array(uuidParam)
  .max(20)
  .refine((g) => new Set(g).size === g.length, { error: 'group_ids: давхардсан' });
// group_ids (засахад): хэрэглэгчид харагдах бүлгүүдийн гишүүнчлэлийг энэ жагсаалтаар солино; харагдахгүй бүлгийн
// гишүүнчлэл хэвээр.
const UpdateBody = z
  .strictObject({ ...UNIT_SHAPE, group_ids: groupIds })
  .partial()
  .refine((b) => Object.keys(b).length > 0, { error: 'өөрчлөх талбар алга' });

// OpenAPI `createUnit`: нэр заавал, бусад нь сонголттой. group_ids — машиныг оруулах бүлгүүд (ACL-д: бүлгийн эрхтэй
// хэрэглэгч өөрт харагдах бүлэгт л үүсгэнэ).
const CreateBody = z
  .strictObject({
    ...UNIT_SHAPE,
    external_id: z.string().trim().min(1).max(128),
    group_ids: groupIds,
  })
  .partial()
  .extend({
    name: z
      .string({ error: (iss) => (iss.input === undefined ? 'name: заавал' : 'name: текст байх ёстой') })
      .trim()
      .min(1, { error: 'name: хоосон байж болохгүй' })
      .max(200),
  });
const BatchItem = CreateBody.extend({ device: BatchDevice.optional() });
const BatchBody = z.strictObject({ items: z.unknown(), validate_only: z.boolean().default(false) });
type CreateBody = z.infer<typeof CreateBody>;
type UpdateBody = z.infer<typeof UpdateBody>;
const UPDATABLE = [
  'name',
  'plate_number',
  'vin',
  'type',
  'icon',
  'color',
  'ignition_sensor',
  'make',
  'model',
  'year',
  'fuel_type',
  'capacity_kg',
  'stop_min_minutes',
  'stop_speed_kmh',
] as const;

// Өгсөн баганыг л солино ($4 — өгсөн баганын нэрс, $5… — утга UPDATABLE-ийн дарааллаар; $19/$20 — нэмэлт
// талбарын бичих утга ба арилгах түлхүүрүүд). ACL: харагдах машин.
const UPDATE_SQL = `UPDATE units u SET
         name            = CASE WHEN 'name'            = ANY($4::text[]) THEN $5  ELSE u.name END,
         plate_number    = CASE WHEN 'plate_number'    = ANY($4::text[]) THEN $6  ELSE u.plate_number END,
         vin             = CASE WHEN 'vin'             = ANY($4::text[]) THEN $7  ELSE u.vin END,
         type            = CASE WHEN 'type'            = ANY($4::text[]) THEN $8  ELSE u.type END,
         icon            = CASE WHEN 'icon'            = ANY($4::text[]) THEN $9  ELSE u.icon END,
         color           = CASE WHEN 'color'           = ANY($4::text[]) THEN $10 ELSE u.color END,
         ignition_sensor = CASE WHEN 'ignition_sensor' = ANY($4::text[]) THEN $11 ELSE u.ignition_sensor END,
         make            = CASE WHEN 'make'            = ANY($4::text[]) THEN $12 ELSE u.make END,
         model           = CASE WHEN 'model'           = ANY($4::text[]) THEN $13 ELSE u.model END,
         year            = CASE WHEN 'year'            = ANY($4::text[]) THEN $14::smallint ELSE u.year END,
         fuel_type       = CASE WHEN 'fuel_type'       = ANY($4::text[]) THEN $15 ELSE u.fuel_type END,
         capacity_kg     = CASE WHEN 'capacity_kg'     = ANY($4::text[]) THEN $16::integer ELSE u.capacity_kg END,
         stop_min_minutes = CASE WHEN 'stop_min_minutes' = ANY($4::text[]) THEN $17::smallint ELSE u.stop_min_minutes END,
         stop_speed_kmh  = CASE WHEN 'stop_speed_kmh'  = ANY($4::text[]) THEN $18::smallint ELSE u.stop_speed_kmh END,
         custom_fields   = CASE WHEN 'custom_fields'   = ANY($4::text[])
                                THEN (u.custom_fields || $19::jsonb) - $20::text[] ELSE u.custom_fields END,
         tags            = CASE WHEN 'tags' = ANY($4::text[]) THEN $21::text[] ELSE u.tags END
    FROM app.visible_unit_ids($2) v
   WHERE u.tenant_id = $1 AND u.id = $3::uuid AND v.unit_id = u.id AND u.status <> 'deleted'
   RETURNING 1`;

// Шинэ машин. type/ignition_sensor өгөөгүй бол баганын анхдагч. unit_limit-ийг сан мөрдүүлнэ (trigger,
// units_tenant_unit_limit), external_id-ийн давхардлыг unique index (units_external_id_key).
const INSERT_SQL = `INSERT INTO units (tenant_id, external_id, name, plate_number, vin, type, icon, color,
                     ignition_sensor, make, model, year, fuel_type, capacity_kg, custom_fields, stop_min_minutes, stop_speed_kmh, tags)
   VALUES ($1, $2, $3, $4, $5, COALESCE($6, 'car'), $7, $8, COALESCE($9, 'connected'), $10, $11,
           $12::smallint, $13, $14::integer, $15::jsonb, COALESCE($16::smallint, 5), COALESCE($17::smallint, 3), $18::text[])
   RETURNING id::text AS id`;

// Бүлэг: tenant-д байгаа, бүлгийн эрхтэй хэрэглэгчид өөрийн бүлэг (дэд бүлгийн хамт) — app.visible_unit_ids-тэй
// ижил мод. Тоолоод өгсөнтэй тулгана.
export const GROUPS_OK_SQL = `WITH RECURSIVE allowed AS (
    SELECT ug.group_id AS id FROM user_unit_groups ug WHERE ug.tenant_id = $1 AND ug.user_id = $2
    UNION
    SELECT c.id FROM unit_groups c JOIN allowed a ON c.parent_id = a.id WHERE c.tenant_id = $1
  )
  SELECT count(*)::int AS n FROM unit_groups g
   WHERE g.tenant_id = $1 AND g.id = ANY($3::uuid[])
     AND ($4::boolean OR g.id IN (SELECT id FROM allowed))`;

const ADD_MEMBERS_SQL = `INSERT INTO unit_group_members (tenant_id, unit_id, group_id)
  SELECT $1, $2::uuid, g FROM unnest($3::uuid[]) AS g ON CONFLICT DO NOTHING`;

export const TREE_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('unit_groups:' || $1, 0))`;

// Харагдах бүлгүүдээс шинэ жагсаалтад ороогүй гишүүнчлэлийг хасна ($5 — бүх бүлэг харагдана).
const DROP_MEMBERS_SQL = `WITH RECURSIVE allowed AS (
    SELECT ug.group_id AS id FROM user_unit_groups ug WHERE ug.tenant_id = $1 AND ug.user_id = $2
    UNION
    SELECT c.id FROM unit_groups c JOIN allowed a ON c.parent_id = a.id WHERE c.tenant_id = $1
  )
  DELETE FROM unit_group_members m
   WHERE m.tenant_id = $1 AND m.unit_id = $3::uuid AND NOT (m.group_id = ANY($4::uuid[]))
     AND ($5::boolean OR m.group_id IN (SELECT id FROM allowed))`;

export const pgError = (err: unknown): { code?: string; constraint?: string } =>
  typeof err === 'object' && err !== null ? err : {};

export const UNIT_LIMIT_MESSAGE = 'Байгууллагын машины хязгаарт хүрсэн. Хязгаар нэмүүлэхээр Nomada-д хандана уу';

// Cursor: "<updated_at>|<id>" base64url — keyset, OFFSET-гүй.
const encodeCursor = (r: Row): string => Buffer.from(`${r.updated_ts}|${r.id}`, 'utf8').toString('base64url');
function decodeCursor(cursor: string): { ts: string; id: string } {
  const [ts, id, ...rest] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (rest.length > 0 || !ts || !id || !UUID.test(id) || Number.isNaN(Date.parse(ts))) {
    throw new BadRequestException('after: буруу cursor');
  }
  return { ts, id };
}

const SELECT = `SELECT u.id::text AS id, u.external_id, u.name, u.plate_number, u.vin, u.type, u.icon, u.color,
         u.ignition_sensor, u.make, u.model, u.year, u.fuel_type, u.capacity_kg, u.stop_min_minutes, u.stop_speed_kmh, u.status,
         u.custom_fields, u.tags, u.created_at, u.updated_at, u.updated_at::text AS updated_ts,
         COALESCE((SELECT array_agg(m.group_id::text ORDER BY m.group_id) FROM unit_group_members m
                    WHERE m.tenant_id = u.tenant_id AND m.unit_id = u.id), '{}') AS group_ids
    FROM app.visible_unit_ids($2) v
    JOIN units u ON u.tenant_id = $1 AND u.id = v.unit_id AND u.status <> 'deleted'`;

// Бүлгээр шүүх: сонгосон бүлэг ба ($9 бол) дэд бүлгүүд. Өөр tenant-ийн эсвэл үл мэдэгдэх бүлэг → хоосон.
const LIST_SQL = `WITH RECURSIVE g AS (
    SELECT id FROM unit_groups WHERE tenant_id = $1 AND id = $3::uuid
    UNION
    SELECT c.id FROM unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = $1 AND $9::boolean
  )
  ${SELECT}
   WHERE ($3::uuid IS NULL OR EXISTS (
           SELECT 1 FROM unit_group_members m JOIN g ON g.id = m.group_id
            WHERE m.tenant_id = $1 AND m.unit_id = u.id))
     AND ($4::timestamptz IS NULL OR u.updated_at >= $4::timestamptz)
     AND ($5::text IS NULL OR u.external_id = $5)
     AND ($10::text IS NULL OR EXISTS (SELECT 1 FROM unnest(u.tags) AS t(tag) WHERE lower(t.tag) = lower($10)))
     AND ($6::timestamptz IS NULL OR (u.updated_at, u.id) > ($6::timestamptz, $7::uuid))
   ORDER BY u.updated_at, u.id
   LIMIT $8`;

const GET_SQL = `${SELECT} WHERE u.id = $3::uuid`;

export interface UnitsPageQuery {
  groupId: string | null;
  /** Дэд бүлгүүдийн машиныг оруулах (groupId-тэй үед). */
  recursive: boolean;
  updatedSince?: string | null;
  externalId?: string | null;
  tag?: string | null;
  after?: string | undefined;
  limit: number;
  fields?: readonly Field[] | undefined;
}

/** Харагдах машинуудын хуудас (keyset). `/units` ба `/groups/{id}/units` хоёулаа. */
export async function queryUnitsPage(
  tx: TenantTx,
  p: Principal,
  q: UnitsPageQuery,
): Promise<{ data: Partial<UnitView>[]; next_cursor: string | null }> {
  const after = q.after === undefined ? null : decodeCursor(q.after);
  const rows = await tx.query<Row>(LIST_SQL, [
    p.tenantId,
    p.userId,
    q.groupId,
    q.updatedSince ?? null,
    q.externalId ?? null,
    after?.ts ?? null,
    after?.id ?? null,
    q.limit + 1,
    q.recursive,
    q.tag ?? null,
  ]);
  const page = rows.slice(0, q.limit);
  const last = page.at(-1);
  return {
    data: page.map((r) => view(r, q.fields)),
    next_cursor: rows.length > q.limit && last ? encodeCursor(last) : null,
  };
}

function view(r: Row, fields: readonly Field[] | undefined): Partial<UnitView> {
  const full: UnitView = {
    id: r.id,
    external_id: r.external_id,
    name: r.name,
    plate_number: r.plate_number,
    vin: r.vin,
    type: r.type,
    icon: r.icon,
    color: r.color,
    ignition_sensor: r.ignition_sensor,
    make: r.make,
    model: r.model,
    year: r.year,
    fuel_type: r.fuel_type,
    capacity_kg: r.capacity_kg,
    stop_min_minutes: r.stop_min_minutes,
    stop_speed_kmh: r.stop_speed_kmh,
    active: r.status === 'active',
    group_ids: r.group_ids,
    tags: r.tags,
    custom_fields: r.custom_fields,
    created_at: r.created_at.toISOString(),
    updated_at: r.updated_at.toISOString(),
  };
  if (!fields || fields.length === 0) return full;
  // `id` үргэлж — клиент мөрийг танихад.
  const out: Partial<Record<Field, unknown>> = { id: full.id };
  for (const f of fields) out[f] = full[f];
  return out as Partial<UnitView>;
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}

@Controller('v1/units')
export class UnitsController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  private static allow(p: Principal): void {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
  }

  /** Байгууллагад хэрэглэж байгаа бичлэгээр. `except` — энэ машин өөрөө: том, жижиг үсгийг нь засаж болно. */
  async #tags(tx: TenantTx, p: Principal, tags: readonly string[] | undefined, except: readonly string[]): Promise<string[]> {
    if (!tags || tags.length === 0) return [];
    return tags.map(await canonicalTags(tx, p.tenantId, except));
  }

  /**
   * OpenAPI `createUnit` (M06): машин бүртгэх. Эрх `units.configure`. Бүлгийн эрхтэй хэрэглэгч машиныг өөрийн
   * бүлгийн аль нэгэнд заавал оруулна (эс бөгөөс өөрөө харахгүй машин үүснэ). 409 — external_id давхардсан эсвэл
   * байгууллагын машины хязгаар (unit_limit) хүрсэн.
   */
  @Post()
  @HttpCode(201)
  async create(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<Partial<UnitView>> {
    if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
    const b: CreateBody = parse(CreateBody, body);
    const groups = b.group_ids ?? [];
    if (p.unitAccess === 'groups' && groups.length === 0) {
      throw new BadRequestException('group_ids: таны эрх бүлгээр хязгаарлагдсан тул машиныг бүлэгт оруулна уу');
    }
    try {
      const row = await this.db.withTenant(p.tenantId, async (tx) => {
        if (groups.length > 0) {
          // PATCH-тай адил: зэрэг устгасан бүлэгт нэмэхэд FK алдаа (500) гарахгүй.
          await tx.query(TREE_LOCK_SQL, [p.tenantId]);
          const ok = await tx.query<{ n: number }>(GROUPS_OK_SQL, [
            p.tenantId,
            p.userId,
            groups,
            p.unitAccess === 'all',
          ]);
          if (ok[0]?.n !== groups.length) throw new BadRequestException('group_ids: үл мэдэгдэх эсвэл эрхгүй бүлэг');
        }
        let custom: Record<string, unknown> = {};
        if (b.custom_fields !== undefined) {
          const checked = checkCustomFields(await fieldDefsForWrite(tx, p.tenantId, UNIT_FIELDS), b.custom_fields);
          if ('errors' in checked) throw new BadRequestException(checked.errors.join('; '));
          custom = checked.set;
        }
        const inserted = await tx.query<{ id: string }>(INSERT_SQL, [
          p.tenantId,
          b.external_id ?? null,
          b.name,
          b.plate_number ?? null,
          b.vin ?? null,
          b.type ?? null,
          b.icon ?? null,
          b.color ?? null,
          b.ignition_sensor ?? null,
          b.make ?? null,
          b.model ?? null,
          b.year ?? null,
          b.fuel_type ?? null,
          b.capacity_kg ?? null,
          JSON.stringify(custom),
          b.stop_min_minutes ?? null,
          b.stop_speed_kmh ?? null,
          await this.#tags(tx, p, b.tags, []),
        ]);
        const id = inserted[0]?.id;
        if (!id) throw new Error('units INSERT мөр буцаасангүй');
        if (groups.length > 0) await tx.query(ADD_MEMBERS_SQL, [p.tenantId, id, groups]);
        const rows = await tx.query<Row>(GET_SQL, [p.tenantId, p.userId, id]);
        // Харагдахгүй бол rollback — commit-ийн дараа 500 буцааж давхар машин үүсгэхгүй.
        if (!rows[0]) throw new Error('шинэ машин хэрэглэгчид харагдсангүй');
        return rows[0];
      });
      return view(row, undefined);
    } catch (err) {
      const e = pgError(err);
      if (e.code === '23505' && e.constraint === 'units_external_id_key') {
        throw new ConflictException('external_id: ийм дугаартай машин бүртгэлтэй эсвэл архивт байна');
      }
      if (e.code === '23514' && e.constraint === 'units_tenant_unit_limit') {
        throw new ConflictException(UNIT_LIMIT_MESSAGE);
      }
      throw err;
    }
  }

  /** OpenAPI `createUnitsBatch` (M06, M08): файлаас машин, төхөөрөмжийг бүртгэх. Дүрэм нь `units-batch.ts`-д. */
  @Post('batch')
  @HttpCode(200)
  async batch(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<BatchView> {
    if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
    const env = parse(BatchBody, body);
    const items = parseBatch(BatchItem, { items: env.items }, (b) => {
      if (p.unitAccess === 'groups' && !b.group_ids?.length) {
        return 'group_ids: таны эрх бүлгээр хязгаарлагдсан тул машиныг бүлэгт оруулна уу';
      }
      const noProtocol = b.device && b.device.protocol === undefined && b.device.model_id === undefined;
      return noProtocol ? 'device: төхөөрөмжийн загвар эсвэл протокол заавал' : null;
    });
    try {
      return await this.db.withTenant(p.tenantId, (tx) =>
        writeUnits(tx, p, items, UNIT_LIMIT_MESSAGE, env.validate_only),
      );
    } catch (err) {
      if (err instanceof DryRun) return err.view;
      if (pgError(err).code === '23505') {
        throw new ConflictException('external_id: ийм дугаартай машин бүртгэлтэй эсвэл архивт байна');
      }
      throw err;
    }
  }

  /**
   * OpenAPI `updateUnit` (M01, M06): нэр, дугаар, төрөл, icon, өнгө, асаалтын мэдрэгч, марк/загвар/он/түлш/даац,
   * нэмэлт талбар.
   * Эрх `units.configure`; машин хэрэглэгчид харагдах ёстой (ACL) — харагдахгүй эсвэл устгасан бол 404.
   */
  @Patch(':unit_id')
  async update(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Body() body: unknown,
  ): Promise<Partial<UnitView>> {
    if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
    const id = uuidParam.safeParse(unitParam);
    if (!id.success) throw new BadRequestException('unit_id: UUID биш');
    const b: UpdateBody = parse(UpdateBody, body);
    const cols: string[] = UPDATABLE.filter((c) => b[c] !== undefined);
    if (b.custom_fields !== undefined) cols.push('custom_fields');
    if (b.tags !== undefined) cols.push('tags');
    const groups = b.group_ids;
    if (groups?.length === 0 && p.unitAccess === 'groups') {
      throw new BadRequestException('group_ids: таны эрх бүлгээр хязгаарлагдсан тул машин дор хаяж нэг бүлэгт байна');
    }
    const row = await this.db.withTenant(p.tenantId, async (tx) => {
      let custom: { set: Record<string, unknown>; remove: string[] } = { set: {}, remove: [] };
      if (b.custom_fields !== undefined) {
        const checked = checkCustomFields(await fieldDefsForWrite(tx, p.tenantId, UNIT_FIELDS), b.custom_fields);
        if ('errors' in checked) throw new BadRequestException(checked.errors.join('; '));
        custom = checked;
      }
      const updated = await tx.query(UPDATE_SQL, [
        p.tenantId,
        p.userId,
        id.data,
        cols,
        ...UPDATABLE.map((c) => b[c] ?? null),
        JSON.stringify(custom.set),
        custom.remove,
        await this.#tags(tx, p, b.tags, [id.data]),
      ]);
      if (updated.length === 0) return undefined;
      if (groups !== undefined) {
        // Бүлгийн модны өөрчлөлттэй (устгах, зөөх) дараалуулна — зэрэг устгасан бүлэгт FK алдаа (500) гарахгүй.
        await tx.query(TREE_LOCK_SQL, [p.tenantId]);
        if (groups.length > 0) {
          const ok = await tx.query<{ n: number }>(GROUPS_OK_SQL, [p.tenantId, p.userId, groups, p.unitAccess === 'all']);
          if (ok[0]?.n !== groups.length) throw new BadRequestException('group_ids: үл мэдэгдэх эсвэл эрхгүй бүлэг');
        }
        await tx.query(DROP_MEMBERS_SQL, [p.tenantId, p.userId, id.data, groups, p.unitAccess === 'all']);
        await tx.query(ADD_MEMBERS_SQL, [p.tenantId, id.data, groups]);
      }
      const rows = await tx.query<Row>(GET_SQL, [p.tenantId, p.userId, id.data]);
      return rows[0];
    });
    if (!row) throw new NotFoundException();
    return view(row, undefined);
  }

  @SupportView()
  @Get()
  @AllowApiKey('units:read', UNIT_READS)
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Query() query: unknown,
  ): Promise<{ data: Partial<UnitView>[]; next_cursor: string | null }> {
    UnitsController.allow(p);
    const q = parse(ListQuery, query);
    return this.db.withTenant(p.tenantId, (tx) =>
      queryUnitsPage(tx, p, {
        groupId: q.group_id ?? null,
        tag: q.tag ?? null,
        recursive: true,
        updatedSince: q.updated_since ?? null,
        externalId: q.external_id ?? null,
        after: q.after,
        limit: q.limit,
        fields: q.fields,
      }),
    );
  }

  @SupportView()
  @Get(':unit_id')
  @AllowApiKey('units:read', UNIT_READS)
  @Header('Cache-Control', 'no-store')
  async get(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Query() query: unknown,
  ): Promise<Partial<UnitView>> {
    UnitsController.allow(p);
    const id = uuidParam.safeParse(unitParam);
    if (!id.success) throw new BadRequestException('unit_id: UUID биш');
    const q = parse(GetQuery, query);
    const rows = await this.db.withTenant(p.tenantId, (tx) => tx.query<Row>(GET_SQL, [p.tenantId, p.userId, id.data]));
    const row = rows[0];
    if (!row) throw new NotFoundException();
    return view(row, q.fields);
  }
}
