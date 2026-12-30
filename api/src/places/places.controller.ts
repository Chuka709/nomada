import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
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
  Res,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { type BatchError, parseBatch, rejectBatch, takenErrors } from '../common/batch';
import { checkCustomFields, customFieldsInput } from '../common/custom-fields';
import { fieldDefsForWrite, PLACE_FIELDS } from '../common/field-defs.controller';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { ObjectStorage } from '../storage/object-storage';
import { photoKey } from './place-photos.controller';

// OpenAPI `listPlaces` … `deletePlace` (M01, POI): харилцагч, агуулах зэрэг цэг. Харах — `positions.view`, өөрчлөх —
// `geofences.edit` (геозонтой нэг эрх). Tenant-ийн хэмжээнд хамаарна (машины бүлгийн ACL-д хамаарахгүй).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const MAX_PLACES = 10_000;

const COLS = `id::text AS id, external_id, name,
         json_build_object('lat', ST_Y(location), 'lon', ST_X(location)) AS location,
         radius_m, address, phone, color, description, custom_fields, created_at, updated_at`;
const LIST_SQL = `SELECT ${COLS} FROM places
   WHERE tenant_id = $1
     AND ($2::text IS NULL OR external_id = $2)
     AND ($3::text IS NULL OR (name, id) > ($3::text, $4::uuid))
   ORDER BY name, id
   LIMIT $5`;
const GET_SQL = `SELECT ${COLS} FROM places WHERE tenant_id = $1 AND id = $2::uuid`;
const COUNT_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('places:' || $1, 0))`;
const COUNT_SQL = 'SELECT count(*)::int AS n FROM places WHERE tenant_id = $1';
const TAKEN_SQL = 'SELECT external_id FROM places WHERE tenant_id = $1 AND external_id = ANY($2::text[])';
const INSERT_SQL = `INSERT INTO places
    (tenant_id, external_id, name, location, radius_m, address, phone, color, description, custom_fields)
  VALUES ($1, $2, $3, ST_SetSRID(ST_MakePoint($4::float8, $5::float8), 4326), $6, $7, $8, $9, $10, $11::jsonb)
  RETURNING ${COLS}`;
const UPDATE_SQL = `UPDATE places SET
         external_id = CASE WHEN 'external_id' = ANY($3::text[]) THEN $4 ELSE external_id END,
         name        = CASE WHEN 'name'        = ANY($3::text[]) THEN $5 ELSE name END,
         location    = CASE WHEN 'location'    = ANY($3::text[])
                            THEN ST_SetSRID(ST_MakePoint($6::float8, $7::float8), 4326) ELSE location END,
         radius_m    = CASE WHEN 'radius_m'    = ANY($3::text[]) THEN $8::float8 ELSE radius_m END,
         address     = CASE WHEN 'address'     = ANY($3::text[]) THEN $9 ELSE address END,
         phone       = CASE WHEN 'phone'       = ANY($3::text[]) THEN $10 ELSE phone END,
         color       = CASE WHEN 'color'       = ANY($3::text[]) THEN $11 ELSE color END,
         description = CASE WHEN 'description' = ANY($3::text[]) THEN $12 ELSE description END,
         custom_fields = (custom_fields || $13::jsonb) - $14::text[]
   WHERE tenant_id = $1 AND id = $2::uuid
  RETURNING ${COLS}`;
// Зураг нэмэхтэй дараалуулна (place-photos.controller): түгжээний дараа уншсан зургууд бүрэн.
const DELETE_LOCK_SQL = 'SELECT 1 FROM places WHERE tenant_id = $1 AND id = $2::uuid FOR UPDATE';
const PHOTOS_SQL = 'SELECT id::text AS id FROM place_photos WHERE tenant_id = $1 AND place_id = $2::uuid';
const DELETE_SQL = 'DELETE FROM places WHERE tenant_id = $1 AND id = $2::uuid RETURNING 1';

const text = (field: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, { error: `${field}: хоосон байж болохгүй` })
    .max(max, { error: `${field}: ${String(max)} тэмдэгтээс ихгүй` });
const SHAPE = {
  external_id: text('external_id', 128).nullable(),
  name: text('name', 200),
  location: z.strictObject({
    lat: z.number().min(-90, { error: 'lat: -90…90' }).max(90, { error: 'lat: -90…90' }),
    lon: z.number().min(-180, { error: 'lon: -180…180' }).max(180, { error: 'lon: -180…180' }),
  }),
  radius_m: z.number().positive({ error: 'radius_m: 0-ээс их' }).max(100_000, { error: 'radius_m: 100 км-ээс ихгүй' }),
  address: text('address', 500).nullable(),
  phone: text('phone', 64).nullable(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, { error: 'color: #rrggbb' })
    .nullable(),
  description: text('description', 2000).nullable(),
  // Өгсөн түлхүүрүүдийг л солино, `null` — арилгана.
  custom_fields: customFieldsInput,
};
const UpdateBody = z
  .strictObject(SHAPE)
  .partial()
  .refine((b) => Object.keys(b).length > 0, { error: 'өөрчлөх талбар алга' });
const CreateBody = z.strictObject({
  ...z.strictObject(SHAPE).partial().shape,
  name: SHAPE.name,
  location: SHAPE.location,
  radius_m: SHAPE.radius_m.default(100),
});
const ListQuery = z.object({
  external_id: z.string().max(128).optional(),
  after: z.string().max(1024).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});

const insertArgs = (
  tenantId: string,
  b: z.infer<typeof CreateBody>,
  custom: Record<string, unknown>,
): unknown[] => [
  tenantId,
  b.external_id ?? null,
  b.name,
  b.location.lon,
  b.location.lat,
  b.radius_m,
  b.address ?? null,
  b.phone ?? null,
  b.color ?? null,
  b.description ?? null,
  JSON.stringify(custom),
];

const isUniqueViolation = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === '23505';

interface PlaceRow {
  id: string;
  external_id: string | null;
  name: string;
  location: { lat: number; lon: number };
  radius_m: number;
  address: string | null;
  phone: string | null;
  color: string | null;
  description: string | null;
  custom_fields: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
}
export interface PlaceView extends Omit<PlaceRow, 'created_at' | 'updated_at'> {
  created_at: string;
  updated_at: string;
}
const view = (r: PlaceRow): PlaceView => ({
  ...r,
  created_at: r.created_at.toISOString(),
  updated_at: r.updated_at.toISOString(),
});

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}

async function checkedCustom(
  tx: TenantTx,
  tenantId: string,
  input: Record<string, unknown> | undefined,
): Promise<{ set: Record<string, unknown>; remove: string[] }> {
  if (input === undefined) return { set: {}, remove: [] };
  const r = checkCustomFields(await fieldDefsForWrite(tx, tenantId, PLACE_FIELDS), input);
  if ('errors' in r) throw new BadRequestException(r.errors.join('; '));
  return r;
}

const encodeCursor = (r: PlaceRow): string =>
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

function placeId(raw: string): string {
  const id = raw.toLowerCase();
  if (!UUID.test(id)) throw new BadRequestException('place_id: UUID биш');
  return id;
}

@Controller('v1/places')
export class PlacesController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ObjectStorage) private readonly storage: ObjectStorage,
  ) {}

  private static read(p: Principal): void {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
  }

  private static edit(p: Principal): void {
    if (!p.permissions.includes('geofences.edit')) throw new ForbiddenException();
  }

  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Query() query: unknown,
  ): Promise<{ data: PlaceView[]; next_cursor: string | null }> {
    PlacesController.read(p);
    const q = parse(ListQuery, query);
    const after = q.after === undefined ? null : decodeCursor(q.after);
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<PlaceRow>(LIST_SQL, [
        p.tenantId,
        q.external_id ?? null,
        after?.name ?? null,
        after?.id ?? null,
        q.limit + 1,
      ]),
    );
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return { data: page.map(view), next_cursor: rows.length > q.limit && last ? encodeCursor(last) : null };
  }

  @SupportView()
  @Get(':place_id')
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal, @Param('place_id') raw: string): Promise<PlaceView> {
    PlacesController.read(p);
    const id = placeId(raw);
    const [row] = await this.db.withTenant(p.tenantId, (tx) => tx.query<PlaceRow>(GET_SQL, [p.tenantId, id]));
    if (!row) throw new NotFoundException();
    return view(row);
  }

  @Post()
  @HttpCode(201)
  async create(
    @CurrentPrincipal() p: Principal,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<PlaceView> {
    PlacesController.edit(p);
    const b = parse(CreateBody, body);
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        await tx.query(COUNT_LOCK_SQL, [p.tenantId]);
        const [c] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
        if ((c?.n ?? 0) >= MAX_PLACES) throw new ConflictException(`цэг ${String(MAX_PLACES)}-аас олон байж болохгүй`);
        const custom = await checkedCustom(tx, p.tenantId, b.custom_fields);
        const [row] = await tx.query<PlaceRow>(INSERT_SQL, insertArgs(p.tenantId, b, custom.set));
        if (!row) throw new Error('цэг үүссэнгүй');
        res.header('Location', `/v1/places/${row.id}`);
        return view(row);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('external_id: давхардсан');
      throw err;
    }
  }

  @Post('batch')
  @HttpCode(201)
  async createMany(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<{ data: PlaceView[] }> {
    PlacesController.edit(p);
    const items = parseBatch(CreateBody, body);
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        await tx.query(COUNT_LOCK_SQL, [p.tenantId]);
        const [c] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
        if ((c?.n ?? 0) + items.length > MAX_PLACES) {
          throw new ConflictException(`цэг ${String(MAX_PLACES)}-аас олон байж болохгүй`);
        }
        const taken = await tx.query<{ external_id: string }>(TAKEN_SQL, [
          p.tenantId,
          items.flatMap((b) => b.external_id ?? []),
        ]);
        const errors: BatchError[] = takenErrors(items, taken);
        const defs = items.some((b) => b.custom_fields) ? await fieldDefsForWrite(tx, p.tenantId, PLACE_FIELDS) : [];
        const customs = items.map((b, index) => {
          const checked = checkCustomFields(defs, b.custom_fields ?? {});
          if ('set' in checked) return checked.set;
          errors.push({ index, field: 'custom_fields', message: checked.errors.join('; ') });
          return {};
        });
        rejectBatch(errors);
        const data: PlaceView[] = [];
        for (const [i, b] of items.entries()) {
          const [row] = await tx.query<PlaceRow>(INSERT_SQL, insertArgs(p.tenantId, b, customs[i] ?? {}));
          if (!row) throw new Error('цэг үүссэнгүй');
          data.push(view(row));
        }
        return { data };
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('external_id: давхардсан');
      throw err;
    }
  }

  @Patch(':place_id')
  async update(
    @CurrentPrincipal() p: Principal,
    @Param('place_id') raw: string,
    @Body() body: unknown,
  ): Promise<PlaceView> {
    PlacesController.edit(p);
    const id = placeId(raw);
    const b = parse(UpdateBody, body);
    try {
      const [row] = await this.db.withTenant(p.tenantId, async (tx) => {
        const custom = await checkedCustom(tx, p.tenantId, b.custom_fields);
        return tx.query<PlaceRow>(UPDATE_SQL, [
          p.tenantId,
          id,
          Object.keys(b),
          b.external_id ?? null,
          b.name ?? null,
          b.location?.lon ?? null,
          b.location?.lat ?? null,
          b.radius_m ?? null,
          b.address ?? null,
          b.phone ?? null,
          b.color ?? null,
          b.description ?? null,
          JSON.stringify(custom.set),
          custom.remove,
        ]);
      });
      if (!row) throw new NotFoundException();
      return view(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('external_id: давхардсан');
      throw err;
    }
  }

  @Delete(':place_id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('place_id') raw: string): Promise<void> {
    PlacesController.edit(p);
    const id = placeId(raw);
    const photos = await this.db.withTenant(p.tenantId, async (tx) => {
      const found = await tx.query(DELETE_LOCK_SQL, [p.tenantId, id]);
      if (found.length === 0) throw new NotFoundException();
      const rows = await tx.query<{ id: string }>(PHOTOS_SQL, [p.tenantId, id]);
      await tx.query(DELETE_SQL, [p.tenantId, id]);
      return rows;
    });
    await this.storage.removeQuietly(photos.map((x) => photoKey(p.tenantId, id, x.id)));
  }
}
