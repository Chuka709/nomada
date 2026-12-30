import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { AllowApiKey, reads } from '../auth/api-key';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { type BatchError, parseBatch, rejectBatch, takenErrors } from '../common/batch';
import { guardRuleUse } from '../common/rule-in-use';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { MAX_GEOFENCE_GROUPS } from './geofence-groups.controller';
import { Geometry, type Kind, kindError } from './geometry';

// OpenAPI `listGeofences` … `deleteGeofence` (M01): геозон — олон өнцөгт, тойрог, зам (өргөнтэй шугам).
// Харах — `positions.view`, өөрчлөх — `geofences.edit`. Геозон tenant-ийн хэмжээнд хамаарна (машины бүлгийн ACL-д
// хамаарахгүй). `kind` үүсгэсний дараа өөрчлөгдөхгүй: M02-ын дүрэм, M03-ын тайлан хэлбэрээс хамаарна.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** M01: байгууллагад 10 000 геозон хүртэл. */
export const MAX_GEOFENCES = 10_000;

// 7 орон ≈ 1 см.
const COLS = `id::text AS id, external_id, name, kind, ST_AsGeoJSON(geometry, 7)::json AS geometry,
         radius_m, width_m, color, description,
         ARRAY(SELECT m.group_id::text FROM geofence_group_members m
                WHERE m.tenant_id = geofences.tenant_id AND m.geofence_id = geofences.id ORDER BY m.group_id) AS groups,
         created_at, updated_at`;
const LIST_SQL = `SELECT ${COLS} FROM geofences
   WHERE tenant_id = $1
     AND ($2::text IS NULL OR external_id = $2)
     AND ($3::text IS NULL OR (name, id) > ($3::text, $4::uuid))
     AND ($6::uuid IS NULL OR EXISTS (SELECT 1 FROM geofence_group_members m
           WHERE m.tenant_id = $1 AND m.group_id = $6::uuid AND m.geofence_id = geofences.id))
   ORDER BY name, id
   LIMIT $5`;
const GET_SQL = `SELECT ${COLS} FROM geofences WHERE tenant_id = $1 AND id = $2::uuid`;
const LOCK_SQL = `SELECT kind, radius_m, width_m FROM geofences WHERE tenant_id = $1 AND id = $2::uuid FOR UPDATE`;
const COUNT_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('geofences:' || $1, 0))`;
const COUNT_SQL = 'SELECT count(*)::int AS n FROM geofences WHERE tenant_id = $1';
const VALID_SQL = 'SELECT ST_IsValid(ST_SetSRID(ST_GeomFromGeoJSON($1::text), 4326)) AS ok';
const INVALID_SQL = `SELECT (i - 1)::int AS index FROM unnest($1::text[]) WITH ORDINALITY AS t(g, i)
   WHERE NOT ST_IsValid(ST_SetSRID(ST_GeomFromGeoJSON(g), 4326))`;
const TAKEN_SQL = 'SELECT external_id FROM geofences WHERE tenant_id = $1 AND external_id = ANY($2::text[])';
const INSERT_SQL = `INSERT INTO geofences
    (tenant_id, external_id, name, kind, geometry, radius_m, width_m, color, description)
  VALUES ($1, $2, $3, $4, ST_SetSRID(ST_GeomFromGeoJSON($5::text), 4326), $6, $7, $8, $9)
  RETURNING ${COLS}`;
const UPDATE_SQL = `UPDATE geofences SET
         external_id = CASE WHEN 'external_id' = ANY($3::text[]) THEN $4 ELSE external_id END,
         name        = CASE WHEN 'name'        = ANY($3::text[]) THEN $5 ELSE name END,
         geometry    = CASE WHEN 'geometry'    = ANY($3::text[])
                            THEN ST_SetSRID(ST_GeomFromGeoJSON($6::text), 4326) ELSE geometry END,
         radius_m    = CASE WHEN 'radius_m'    = ANY($3::text[]) THEN $7::float8 ELSE radius_m END,
         width_m     = CASE WHEN 'width_m'     = ANY($3::text[]) THEN $8::float8 ELSE width_m END,
         color       = CASE WHEN 'color'       = ANY($3::text[]) THEN $9 ELSE color END,
         description = CASE WHEN 'description' = ANY($3::text[]) THEN $10 ELSE description END
   WHERE tenant_id = $1 AND id = $2::uuid
  RETURNING ${COLS}`;
// KEY SHARE: шалгаснаас хойш бүлэг зэрэг устахгүй.
const LOCK_GROUPS_SQL = `SELECT id::text AS id FROM geofence_groups WHERE tenant_id = $1 AND id = ANY($2::uuid[])
   ORDER BY id FOR KEY SHARE`;
const LEAVE_GROUPS_SQL = `DELETE FROM geofence_group_members
   WHERE tenant_id = $1 AND geofence_id = $2::uuid AND group_id <> ALL($3::uuid[])`;
const JOIN_GROUPS_SQL = `INSERT INTO geofence_group_members (tenant_id, group_id, geofence_id)
  SELECT $1, x, $2::uuid FROM unnest($3::uuid[]) AS x ON CONFLICT DO NOTHING`;
const DELETE_SQL = 'DELETE FROM geofences WHERE tenant_id = $1 AND id = $2::uuid RETURNING 1';

/** Түлхүүртэй систем хариуг нь авч чадалгүй дахин илгээхэд давхар геозон үүсэхгүй: 409 (багцад 422) ирнэ. */
const NO_EXTERNAL_ID = 'external_id: API түлхүүрээр илгээхэд заавал';

const SHAPE = {
  external_id: z.string().trim().min(1).max(128).nullable(),
  name: z.string().trim().min(1, { error: 'name: хоосон байж болохгүй' }).max(200),
  geometry: Geometry,
  radius_m: z.number().positive({ error: 'radius_m: 0-ээс их' }).max(100_000, { error: 'radius_m: 100 км-ээс ихгүй' }),
  width_m: z.number().positive({ error: 'width_m: 0-ээс их' }).max(10_000, { error: 'width_m: 10 км-ээс ихгүй' }),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, { error: 'color: #rrggbb' })
    .nullable(),
  description: z.string().trim().max(2000).nullable(),
  groups: z
    .array(z.string().toLowerCase().regex(UUID, { error: 'groups: UUID биш' }))
    .max(MAX_GEOFENCE_GROUPS)
    .transform((a) => [...new Set(a)].sort()),
};
const CreateBody = z.strictObject({
  name: SHAPE.name,
  kind: z.enum(['polygon', 'circle', 'corridor']),
  geometry: SHAPE.geometry,
  external_id: SHAPE.external_id.optional(),
  radius_m: SHAPE.radius_m.optional(),
  width_m: SHAPE.width_m.optional(),
  color: SHAPE.color.optional(),
  description: SHAPE.description.optional(),
  groups: SHAPE.groups.optional(),
});
const UpdateBody = z
  .strictObject(SHAPE)
  .partial()
  .refine((b) => Object.keys(b).length > 0, { error: 'өөрчлөх талбар алга' });
const ListQuery = z.object({
  external_id: z.string().max(128).optional(),
  group_id: z.string().toLowerCase().regex(UUID, { error: 'group_id: UUID биш' }).optional(),
  after: z.string().max(1024).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});

const insertArgs = (tenantId: string, b: z.infer<typeof CreateBody>): unknown[] => [
  tenantId,
  b.external_id ?? null,
  b.name,
  b.kind,
  JSON.stringify(b.geometry),
  b.radius_m ?? null,
  b.width_m ?? null,
  b.color ?? null,
  b.description ?? null,
];

const isUniqueViolation = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === '23505';

interface GeofenceRow {
  id: string;
  external_id: string | null;
  name: string;
  kind: Kind;
  geometry: Geometry;
  radius_m: number | null;
  width_m: number | null;
  color: string | null;
  description: string | null;
  groups: string[];
  created_at: Date;
  updated_at: Date;
}
export interface GeofenceView extends Omit<GeofenceRow, 'created_at' | 'updated_at'> {
  created_at: string;
  updated_at: string;
}
interface GeofenceFeature {
  type: 'Feature';
  id: string;
  geometry: Geometry;
  properties: Omit<GeofenceView, 'geometry'>;
}

const view = (r: GeofenceRow): GeofenceView => ({
  ...r,
  created_at: r.created_at.toISOString(),
  updated_at: r.updated_at.toISOString(),
});

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}

const encodeCursor = (r: GeofenceRow): string =>
  Buffer.from(JSON.stringify([r.name, r.id]), 'utf8').toString('base64url');
function decodeCursor(cursor: string): { name: string; id: string } {
  try {
    const v: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const r = z.tuple([z.string().max(200), z.string().regex(UUID)]).safeParse(v);
    if (r.success) return { name: r.data[0], id: r.data[1] };
  } catch {
    // доор
  }
  throw new BadRequestException('after: буруу cursor');
}

function geofenceId(raw: string): string {
  const id = raw.toLowerCase();
  if (!UUID.test(id)) throw new BadRequestException('geofence_id: UUID биш');
  return id;
}

const INVALID_GEOMETRY = 'geometry: хүрээ өөрөө огтлолцсон эсвэл цэгүүд давхацсан байна';
async function assertValid(tx: TenantTx, g: Geometry): Promise<void> {
  const [r] = await tx.query<{ ok: boolean }>(VALID_SQL, [JSON.stringify(g)]);
  if (!r?.ok) throw new UnprocessableEntityException(INVALID_GEOMETRY);
}

const UNKNOWN_GROUP = 'groups: бүлэг олдсонгүй (устгагдсан байж болно)';
/** Олдоогүй бүлгийн id-ууд; олдсоныг transaction дуустал түгжинэ. */
async function missingGroups(tx: TenantTx, tenantId: string, groups: string[]): Promise<Set<string>> {
  if (groups.length === 0) return new Set();
  const found = await tx.query<{ id: string }>(LOCK_GROUPS_SQL, [tenantId, groups]);
  const ids = new Set(found.map((g) => g.id));
  return new Set(groups.filter((g) => !ids.has(g)));
}
async function assertGroups(tx: TenantTx, tenantId: string, groups: string[]): Promise<void> {
  if ((await missingGroups(tx, tenantId, groups)).size > 0) throw new UnprocessableEntityException(UNKNOWN_GROUP);
}

@NeedsModule('alerts')
@Controller('v1/geofences')
export class GeofencesController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  private static read(p: Principal): void {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
  }

  private static edit(p: Principal): void {
    if (!p.permissions.includes('geofences.edit')) throw new ForbiddenException();
  }

  @SupportView()
  @Get()
  @AllowApiKey('geofences:read', reads('geofences'))
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Query() query: unknown,
  ): Promise<{ data: GeofenceView[]; next_cursor: string | null }> {
    GeofencesController.read(p);
    const q = parse(ListQuery, query);
    const after = q.after === undefined ? null : decodeCursor(q.after);
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<GeofenceRow>(LIST_SQL, [
        p.tenantId,
        q.external_id ?? null,
        after?.name ?? null,
        after?.id ?? null,
        q.limit + 1,
        q.group_id ?? null,
      ]),
    );
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return { data: page.map(view), next_cursor: rows.length > q.limit && last ? encodeCursor(last) : null };
  }

  @SupportView()
  @Get(':geofence_id')
  @AllowApiKey('geofences:read', reads('geofences'))
  @Header('Cache-Control', 'no-store')
  async get(
    @CurrentPrincipal() p: Principal,
    @Param('geofence_id') raw: string,
    @Headers('accept') accept: string | undefined,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<GeofenceView | GeofenceFeature> {
    GeofencesController.read(p);
    const id = geofenceId(raw);
    const [row] = await this.db.withTenant(p.tenantId, (tx) => tx.query<GeofenceRow>(GET_SQL, [p.tenantId, id]));
    if (!row) throw new NotFoundException();
    const v = view(row);
    res.header('Vary', 'Accept');
    if (!accept?.includes('application/geo+json')) return v;
    res.header('Content-Type', 'application/geo+json; charset=utf-8');
    const { geometry, ...properties } = v;
    return { type: 'Feature', id: v.id, geometry, properties };
  }

  @Post()
  @AllowApiKey('geofences:write')
  @HttpCode(201)
  async create(
    @CurrentPrincipal() p: Principal,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<GeofenceView> {
    GeofencesController.edit(p);
    const b = parse(CreateBody, body);
    if (p.apiKey && !b.external_id) throw new BadRequestException(NO_EXTERNAL_ID);
    const bad = kindError(b.kind, b.geometry.type, b.radius_m ?? null, b.width_m ?? null);
    if (bad) throw new BadRequestException(bad);
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        await assertValid(tx, b.geometry);
        await tx.query(COUNT_LOCK_SQL, [p.tenantId]);
        const [c] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
        if ((c?.n ?? 0) >= MAX_GEOFENCES) {
          throw new ConflictException(`геозон ${String(MAX_GEOFENCES)}-аас олон байж болохгүй`);
        }
        const [row] = await tx.query<GeofenceRow>(INSERT_SQL, insertArgs(p.tenantId, b));
        if (!row) throw new Error('геозон үүссэнгүй');
        const groups = b.groups ?? [];
        await assertGroups(tx, p.tenantId, groups);
        if (groups.length > 0) await tx.query(JOIN_GROUPS_SQL, [p.tenantId, row.id, groups]);
        res.header('Location', `/v1/geofences/${row.id}`);
        return view({ ...row, groups });
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('external_id: давхардсан');
      throw err;
    }
  }

  @Post('batch')
  @AllowApiKey('geofences:write')
  @HttpCode(201)
  async createMany(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<{ data: GeofenceView[] }> {
    GeofencesController.edit(p);
    const items = parseBatch(CreateBody, body, (b) =>
      kindError(b.kind, b.geometry.type, b.radius_m ?? null, b.width_m ?? null),
    );
    if (p.apiKey) {
      rejectBatch(items.flatMap((b, index) => (b.external_id ? [] : [{ index, field: 'external_id', message: NO_EXTERNAL_ID }])));
    }
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        await tx.query(COUNT_LOCK_SQL, [p.tenantId]);
        const [c] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
        if ((c?.n ?? 0) + items.length > MAX_GEOFENCES) {
          throw new ConflictException(`геозон ${String(MAX_GEOFENCES)}-аас олон байж болохгүй`);
        }
        const invalid = await tx.query<{ index: number }>(INVALID_SQL, [items.map((b) => JSON.stringify(b.geometry))]);
        const taken = await tx.query<{ external_id: string }>(TAKEN_SQL, [
          p.tenantId,
          items.flatMap((b) => b.external_id ?? []),
        ]);
        const missing = await missingGroups(tx, p.tenantId, [...new Set(items.flatMap((b) => b.groups ?? []))]);
        rejectBatch([
          ...invalid.map(({ index }) => ({ index, field: 'geometry', message: INVALID_GEOMETRY })),
          ...takenErrors(items, taken),
          ...items.flatMap((b, index): BatchError[] =>
            b.groups?.some((g) => missing.has(g)) ? [{ index, field: 'groups', message: UNKNOWN_GROUP }] : [],
          ),
        ]);
        const data: GeofenceView[] = [];
        for (const b of items) {
          const [row] = await tx.query<GeofenceRow>(INSERT_SQL, insertArgs(p.tenantId, b));
          if (!row) throw new Error('геозон үүссэнгүй');
          const groups = b.groups ?? [];
          if (groups.length > 0) await tx.query(JOIN_GROUPS_SQL, [p.tenantId, row.id, groups]);
          data.push(view({ ...row, groups }));
        }
        return { data };
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('external_id: давхардсан');
      throw err;
    }
  }

  @Patch(':geofence_id')
  @AllowApiKey('geofences:write')
  async update(
    @CurrentPrincipal() p: Principal,
    @Param('geofence_id') raw: string,
    @Body() body: unknown,
  ): Promise<GeofenceView> {
    GeofencesController.edit(p);
    const id = geofenceId(raw);
    const b = parse(UpdateBody, body);
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        const [cur] = await tx.query<Pick<GeofenceRow, 'kind' | 'radius_m' | 'width_m'>>(LOCK_SQL, [p.tenantId, id]);
        if (!cur) throw new NotFoundException();
        const type = b.geometry?.type ?? ({ polygon: 'Polygon', circle: 'Point', corridor: 'LineString' } as const)[cur.kind];
        const bad = kindError(cur.kind, type, b.radius_m ?? cur.radius_m, b.width_m ?? cur.width_m);
        if (bad) throw new BadRequestException(bad);
        if (b.geometry) await assertValid(tx, b.geometry);
        if (b.groups) {
          await assertGroups(tx, p.tenantId, b.groups);
          await tx.query(LEAVE_GROUPS_SQL, [p.tenantId, id, b.groups]);
          await tx.query(JOIN_GROUPS_SQL, [p.tenantId, id, b.groups]);
        }
        const [row] = await tx.query<GeofenceRow>(UPDATE_SQL, [
          p.tenantId,
          id,
          Object.keys(b),
          b.external_id ?? null,
          b.name ?? null,
          b.geometry ? JSON.stringify(b.geometry) : null,
          b.radius_m ?? null,
          b.width_m ?? null,
          b.color ?? null,
          b.description ?? null,
        ]);
        if (!row) throw new Error('геозон шинэчлэгдсэнгүй');
        return view(row);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('external_id: давхардсан');
      throw err;
    }
  }

  @Delete(':geofence_id')
  @AllowApiKey('geofences:write')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('geofence_id') raw: string): Promise<void> {
    GeofencesController.edit(p);
    const id = geofenceId(raw);
    const rows = await guardRuleUse(() =>
      this.db.withTenant(p.tenantId, (tx) => tx.query(DELETE_SQL, [p.tenantId, id])),
    );
    if (rows.length === 0) throw new NotFoundException();
  }
}
