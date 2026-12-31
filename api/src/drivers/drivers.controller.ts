import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { z } from 'zod';
import { AllowApiKey, reads } from '../auth/api-key';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { checkCustomFields, customFieldsInput } from '../common/custom-fields';
import { DRIVER_FIELDS, fieldDefsForWrite } from '../common/field-defs.controller';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { chatPhotoKey } from '../chat/chat-data';
import { DriverIdp } from '../driver-app/driver-idp';
import { ObjectStorage } from '../storage/object-storage';
import { photoKey } from './driver-photo.controller';
import { lockAssignments, need, parse, pathId, refuseHiddenUnit, requireDriver, UNIT_MATCHES } from './shared';

// OpenAPI `listDrivers` … `deleteDriver` (M04). Унших — `drivers.view` (хувь хүний мэдээлэл), бичих — `drivers.manage`.
// Харагдах хүрээ — app.visible_driver_ids: бүлгээр хязгаарлагдсан хүн өөрийн бүлгийн ба харагдах машины жолоочийг л.

export const MAX_DRIVERS = 5000;

const SELECT = `SELECT d.id::text AS id, d.external_id, d.name, d.phone, d.licence_number, d.licence_classes,
         d.licence_expires_on::text AS licence_expires_on, d.note, d.custom_fields, d.status,
         d.photo_id::text AS photo_id, d.created_at, d.updated_at,
         (SELECT json_build_object('id', g.id, 'name', g.name) FROM unit_groups g
           WHERE g.tenant_id = d.tenant_id AND g.id = d.group_id) AS "group",
         a.id::text AS assignment_id, a.started_at AS assigned_at,
         (SELECT json_build_object('id', u.id, 'name', u.name, 'plate_number', u.plate_number)
            FROM units u JOIN app.visible_unit_ids($2) vu ON vu.unit_id = u.id
           WHERE u.tenant_id = d.tenant_id AND u.id = a.unit_id) AS unit
    FROM drivers d
    LEFT JOIN driver_assignments a ON a.tenant_id = d.tenant_id AND a.driver_id = d.id AND a.ended_at IS NULL
   WHERE d.tenant_id = $1`;
// Утсыг зай, зураасгүйгээр ч хайна. Өдрийг байгууллагын цагийн бүсээр.
const LIST_SQL = `${SELECT}
     AND d.id IN (SELECT driver_id FROM app.visible_driver_ids($2))
     AND d.status = $3
     AND ($4::text IS NULL OR d.name ILIKE $4 OR d.licence_number ILIKE $4 OR d.external_id ILIKE $4
          OR d.phone ILIKE $4 OR ($5::text IS NOT NULL AND regexp_replace(d.phone, '[^0-9]', '', 'g') LIKE $5)
          OR ${UNIT_MATCHES})
     AND ($6::boolean IS NULL OR (a.id IS NOT NULL) = $6)
     AND ($7::int IS NULL OR d.licence_expires_on <=
            (SELECT (now() AT TIME ZONE t.timezone)::date FROM tenants t WHERE t.id = $1) + $7::int)
     AND ($8::text IS NULL OR (d.name, d.id) > ($8::text, $9::uuid))
   ORDER BY d.name, d.id
   LIMIT $10`;
const GET_SQL = `${SELECT} AND d.id = $3::uuid`;
const COUNT_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('drivers:' || $1, 0))`;
const COUNT_SQL = 'SELECT count(*)::int AS n FROM drivers WHERE tenant_id = $1';
// Бүх машин хардаг хүнд бүх бүлэг, хязгаарлагдсанд өөрийн бүлэг ба дэд бүлгүүд (groups.controller-той ижил мод).
const GROUP_SQL = `WITH RECURSIVE me AS (
    SELECT unit_access FROM users WHERE tenant_id = $1 AND id = $2 AND status = 'active'
  ), vis AS (
    SELECT g.id FROM unit_groups g, me WHERE g.tenant_id = $1 AND me.unit_access = 'all'
    UNION
    SELECT ug.group_id FROM user_unit_groups ug, me
     WHERE ug.tenant_id = $1 AND ug.user_id = $2 AND me.unit_access = 'groups'
    UNION
    SELECT c.id FROM unit_groups c JOIN vis ON c.parent_id = vis.id WHERE c.tenant_id = $1
  )
  SELECT (SELECT unit_access FROM me) AS access, EXISTS (SELECT 1 FROM vis WHERE id = $3::uuid) AS ok`;
const INSERT_SQL = `INSERT INTO drivers
    (tenant_id, external_id, name, phone, licence_number, licence_classes, licence_expires_on, group_id, note, custom_fields)
  VALUES ($1, $2, $3, $4, $5, $6::text[], $7::date, $8::uuid, $9, $10::jsonb)
  RETURNING id::text AS id`;
const UPDATE_SQL = `UPDATE drivers SET
         external_id        = CASE WHEN 'external_id'        = ANY($3::text[]) THEN $4 ELSE external_id END,
         name               = CASE WHEN 'name'               = ANY($3::text[]) THEN $5 ELSE name END,
         phone              = CASE WHEN 'phone'              = ANY($3::text[]) THEN $6 ELSE phone END,
         licence_number     = CASE WHEN 'licence_number'     = ANY($3::text[]) THEN $7 ELSE licence_number END,
         licence_classes    = CASE WHEN 'licence_classes'    = ANY($3::text[]) THEN $8::text[] ELSE licence_classes END,
         licence_expires_on = CASE WHEN 'licence_expires_on' = ANY($3::text[]) THEN $9::date ELSE licence_expires_on END,
         group_id           = CASE WHEN 'group_id'           = ANY($3::text[]) THEN $10::uuid ELSE group_id END,
         note               = CASE WHEN 'note'               = ANY($3::text[]) THEN $11 ELSE note END,
         status             = CASE WHEN 'status'             = ANY($3::text[]) THEN $12 ELSE status END,
         custom_fields      = (custom_fields || $13::jsonb) - $14::text[]
   WHERE tenant_id = $1 AND id = $2::uuid`;
const CURRENT_SQL = `SELECT id::text AS id FROM driver_assignments
   WHERE tenant_id = $1 AND driver_id = $2::uuid AND ended_at IS NULL`;
const END_SQL = 'SELECT app.end_driver_assignment($1::uuid, $2::uuid)';
// Аппын нэвтрэх хэрэглэгч (ADR-0022). Санд эрхийг trigger хаана; энэ нь Keycloak-ийн талд.
const SUBJECT_SQL = `SELECT u.idp_subject AS subject FROM drivers d JOIN users u ON u.tenant_id = d.tenant_id AND u.id = d.user_id
   WHERE d.tenant_id = $1 AND d.id = $2::uuid AND u.idp_subject IS NOT NULL`;
const LOCK_DRIVER_SQL = 'SELECT 1 FROM drivers WHERE tenant_id = $1 AND id = $2::uuid FOR UPDATE';
const LOCK_CHAT_SQL = 'SELECT 1 FROM chat_threads WHERE tenant_id = $1 AND driver_id = $2::uuid FOR UPDATE';
const CHAT_PHOTOS_SQL = `SELECT photo_id::text AS photo_id FROM chat_messages
   WHERE tenant_id = $1 AND driver_id = $2::uuid AND photo_id IS NOT NULL`;
const DELETE_SQL = 'DELETE FROM drivers WHERE tenant_id = $1 AND id = $2::uuid RETURNING photo_id::text AS photo_id';

const text = (field: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, { error: `${field}: хоосон байж болохгүй` })
    .max(max, { error: `${field}: ${String(max)} тэмдэгтээс ихгүй` });
const SHAPE = {
  external_id: text('external_id', 128).nullable(),
  name: text('name', 200),
  phone: text('phone', 64).nullable(),
  licence_number: text('licence_number', 64).nullable(),
  licence_classes: z
    .array(z.string().regex(/^[A-Z][A-Z0-9]{0,2}$/, { error: 'licence_classes: B, C1 гэх мэт' }))
    .max(16, { error: 'licence_classes: 16-аас ихгүй' })
    .transform((l) => [...new Set(l)].sort()),
  licence_expires_on: z.iso.date({ error: 'licence_expires_on: YYYY-MM-DD' }).nullable(),
  group_id: z.uuid({ error: 'group_id: UUID биш' }).nullable(),
  note: text('note', 2000).nullable(),
  // Өгсөн түлхүүрүүдийг л солино, `null` — арилгана.
  custom_fields: customFieldsInput,
};
const CreateBody = z.strictObject({ ...z.strictObject(SHAPE).partial().shape, name: SHAPE.name });
const UpdateBody = z
  .strictObject({ ...SHAPE, status: z.enum(['active', 'archived'], { error: 'status: active, archived' }) })
  .partial()
  .refine((b) => Object.keys(b).length > 0, { error: 'өөрчлөх талбар алга' });
const ListQuery = z.object({
  status: z.enum(['active', 'archived']).default('active'),
  q: z.string().trim().max(200).optional(),
  assigned: z.enum(['true', 'false']).optional(),
  licence_expires_within: z.coerce.number().int().min(0).max(365).optional(),
  after: z.string().max(1024).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

interface DriverRow {
  id: string;
  external_id: string | null;
  name: string;
  phone: string | null;
  licence_number: string | null;
  licence_classes: string[];
  licence_expires_on: string | null;
  note: string | null;
  custom_fields: Record<string, unknown>;
  status: 'active' | 'archived';
  photo_id: string | null;
  created_at: Date;
  updated_at: Date;
  group: { id: string; name: string } | null;
  assignment_id: string | null;
  assigned_at: Date | null;
  unit: { id: string; name: string; plate_number: string | null } | null;
}
export interface DriverView
  extends Omit<DriverRow, 'created_at' | 'updated_at' | 'assignment_id' | 'assigned_at' | 'unit'> {
  /** `unit` null — хэрэглэгчид харагдахгүй машинд оноогдсон. */
  assignment: { id: string; started_at: string; unit: DriverRow['unit'] } | null;
  created_at: string;
  updated_at: string;
}
const view = ({ assignment_id, assigned_at, unit, ...r }: DriverRow): DriverView => ({
  ...r,
  assignment: assignment_id && assigned_at ? { id: assignment_id, started_at: assigned_at.toISOString(), unit } : null,
  created_at: r.created_at.toISOString(),
  updated_at: r.updated_at.toISOString(),
});

const isUniqueViolation = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === '23505';
const like = (s: string): string => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const Cursor = z.tuple([z.string().max(200), z.uuid()]);
const encodeCursor = (r: DriverRow): string => Buffer.from(JSON.stringify([r.name, r.id]), 'utf8').toString('base64url');
function decodeCursor(cursor: string): z.infer<typeof Cursor> {
  try {
    const r = Cursor.safeParse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    if (r.success) return r.data;
  } catch {
    // доор
  }
  throw new BadRequestException('after: буруу cursor');
}

async function checkGroup(tx: TenantTx, p: Principal, groupId: string | null): Promise<void> {
  const [r] = await tx.query<{ access: string | null; ok: boolean }>(GROUP_SQL, [p.tenantId, p.userId, groupId]);
  if (groupId === null) {
    // Бүлэггүй жолоочийг бүлгээр хязгаарлагдсан хүн өөрөө ч харахгүй болно.
    if (r?.access !== 'all') throw new BadRequestException('group_id: өөрийн бүлгээс сонгоно');
  } else if (!r?.ok) throw new BadRequestException('group_id: ийм бүлэг алга');
}
async function checkedCustom(
  tx: TenantTx,
  tenantId: string,
  input: Record<string, unknown> | undefined,
): Promise<{ set: Record<string, unknown>; remove: string[] }> {
  if (input === undefined) return { set: {}, remove: [] };
  const r = checkCustomFields(await fieldDefsForWrite(tx, tenantId, DRIVER_FIELDS), input);
  if ('errors' in r) throw new BadRequestException(r.errors.join('; '));
  return r;
}
async function load(tx: TenantTx, p: Principal, id: string): Promise<DriverView> {
  const [row] = await tx.query<DriverRow>(GET_SQL, [p.tenantId, p.userId, id]);
  if (!row) throw new NotFoundException();
  return view(row);
}

@Controller('v1/drivers')
export class DriversController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ObjectStorage) private readonly storage: ObjectStorage,
    @Inject(DriverIdp) private readonly idp: DriverIdp,
  ) {}

  @SupportView()
  @Get()
  @AllowApiKey('drivers:read', reads('drivers'))
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Query() query: unknown,
  ): Promise<{ data: DriverView[]; next_cursor: string | null }> {
    need(p, 'drivers.view');
    const q = parse(ListQuery, query);
    const after = q.after === undefined ? null : decodeCursor(q.after);
    const digits = q.q?.replace(/[\s()+-]/g, '') ?? '';
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<DriverRow>(LIST_SQL, [
        p.tenantId,
        p.userId,
        q.status,
        q.q ? like(q.q) : null,
        /^\d{3,}$/.test(digits) ? `%${digits}%` : null,
        q.assigned === undefined ? null : q.assigned === 'true',
        q.licence_expires_within ?? null,
        after?.[0] ?? null,
        after?.[1] ?? null,
        q.limit + 1,
      ]),
    );
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return { data: page.map(view), next_cursor: rows.length > q.limit && last ? encodeCursor(last) : null };
  }

  @SupportView()
  @Get(':driver_id')
  @AllowApiKey('drivers:read', reads('drivers'))
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal, @Param('driver_id') raw: string): Promise<DriverView> {
    need(p, 'drivers.view');
    const id = pathId(raw);
    return this.db.withTenant(p.tenantId, async (tx) => {
      await requireDriver(tx, p, id);
      return load(tx, p, id);
    });
  }

  @Post()
  @HttpCode(201)
  async create(
    @CurrentPrincipal() p: Principal,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<DriverView> {
    need(p, 'drivers.manage');
    const b = parse(CreateBody, body);
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        await tx.query(COUNT_LOCK_SQL, [p.tenantId]);
        const [c] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
        if ((c?.n ?? 0) >= MAX_DRIVERS) {
          throw new ConflictException(`жолооч ${String(MAX_DRIVERS)}-аас олон байж болохгүй`);
        }
        await checkGroup(tx, p, b.group_id ?? null);
        const custom = await checkedCustom(tx, p.tenantId, b.custom_fields);
        const [row] = await tx.query<{ id: string }>(INSERT_SQL, [
          p.tenantId,
          b.external_id ?? null,
          b.name,
          b.phone ?? null,
          b.licence_number ?? null,
          b.licence_classes ?? [],
          b.licence_expires_on ?? null,
          b.group_id ?? null,
          b.note ?? null,
          JSON.stringify(custom.set),
        ]);
        if (!row) throw new Error('жолооч үүссэнгүй');
        res.header('Location', `/v1/drivers/${row.id}`);
        return load(tx, p, row.id);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('external_id: давхардсан');
      throw err;
    }
  }

  @Patch(':driver_id')
  async update(
    @CurrentPrincipal() p: Principal,
    @Param('driver_id') raw: string,
    @Body() body: unknown,
  ): Promise<DriverView> {
    need(p, 'drivers.manage');
    const id = pathId(raw);
    const b = parse(UpdateBody, body);
    let closed: string | undefined;
    let saved: DriverView;
    try {
      saved = await this.db.withTenant(p.tenantId, async (tx) => {
        if (b.status) await lockAssignments(tx, p.tenantId);
        await requireDriver(tx, p, id);
        if (b.status === 'archived') await refuseHiddenUnit(tx, p, id, null);
        if (b.group_id !== undefined) await checkGroup(tx, p, b.group_id);
        const custom = await checkedCustom(tx, p.tenantId, b.custom_fields);
        await tx.query(UPDATE_SQL, [
          p.tenantId,
          id,
          Object.keys(b),
          b.external_id ?? null,
          b.name ?? null,
          b.phone ?? null,
          b.licence_number ?? null,
          b.licence_classes ?? [],
          b.licence_expires_on ?? null,
          b.group_id ?? null,
          b.note ?? null,
          b.status ?? null,
          JSON.stringify(custom.set),
          custom.remove,
        ]);
        if (b.status === 'archived') {
          const [cur] = await tx.query<{ id: string }>(CURRENT_SQL, [p.tenantId, id]);
          if (cur) await tx.query(END_SQL, [cur.id, p.userId]);
          closed = (await tx.query<{ subject: string }>(SUBJECT_SQL, [p.tenantId, id]))[0]?.subject;
        }
        return load(tx, p, id);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('external_id: давхардсан');
      throw err;
    }
    if (closed) await this.idp.closeQuietly(closed);
    return saved;
  }

  /** Хувь хүний мэдээллийг бүрэн арилгана (оноолтын түүх, зураг, чат хамт). Ажлаас гарсанд `status: archived`. */
  @Delete(':driver_id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('driver_id') raw: string): Promise<void> {
    need(p, 'drivers.manage');
    const id = pathId(raw);
    let subject: string | undefined;
    let chat: { photo_id: string }[] = [];
    const [row] = await this.db.withTenant(p.tenantId, async (tx) => {
      await lockAssignments(tx, p.tenantId);
      await requireDriver(tx, p, id);
      await refuseHiddenUnit(tx, p, id, null);
      subject = (await tx.query<{ subject: string }>(SUBJECT_SQL, [p.tenantId, id]))[0]?.subject;
      // Устгах хооронд шинэ мессеж орохгүй: зураг нь сангаас гадуур үлдэнэ.
      await tx.query(LOCK_DRIVER_SQL, [p.tenantId, id]);
      await tx.query(LOCK_CHAT_SQL, [p.tenantId, id]);
      chat = await tx.query<{ photo_id: string }>(CHAT_PHOTOS_SQL, [p.tenantId, id]);
      return tx.query<{ photo_id: string | null }>(DELETE_SQL, [p.tenantId, id]);
    });
    if (subject) await this.idp.removeQuietly(subject);
    await this.storage.removeQuietly([
      ...(row?.photo_id ? [photoKey(p.tenantId, id, row.photo_id)] : []),
      ...chat.map((c) => chatPhotoKey(p.tenantId, id, c.photo_id)),
    ]);
  }
}
