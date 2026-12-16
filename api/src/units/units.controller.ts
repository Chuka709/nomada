import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';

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
  'active',
  'group_ids',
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
  active: boolean;
  group_ids: string[];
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
  status: string;
  group_ids: string[];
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
  updated_since: z.iso.datetime({ offset: true }).optional(),
  external_id: z.string().min(1).max(128).optional(),
  fields: fieldsParam.optional(),
  after: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});

const GetQuery = z.object({ fields: fieldsParam.optional() });

// Cursor: "<updated_at>|<id>" base64url — keyset, OFFSET-гүй.
const encodeCursor = (r: Row): string => Buffer.from(`${r.updated_ts}|${r.id}`, 'utf8').toString('base64url');
function decodeCursor(cursor: string): { ts: string; id: string } {
  const [ts, id, ...rest] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (rest.length > 0 || !ts || !id || !UUID.test(id) || Number.isNaN(Date.parse(ts))) {
    throw new BadRequestException('after: буруу cursor');
  }
  return { ts, id };
}

const SELECT = `SELECT u.id::text AS id, u.external_id, u.name, u.plate_number, u.vin, u.type, u.status,
         u.custom_fields, u.created_at, u.updated_at, u.updated_at::text AS updated_ts,
         COALESCE((SELECT array_agg(m.group_id::text ORDER BY m.group_id) FROM unit_group_members m
                    WHERE m.tenant_id = u.tenant_id AND m.unit_id = u.id), '{}') AS group_ids
    FROM app.visible_unit_ids($2) v
    JOIN units u ON u.tenant_id = $1 AND u.id = v.unit_id AND u.status <> 'deleted'`;

// Бүлгээр шүүх: сонгосон бүлэг ба дэд бүлгүүд. Өөр tenant-ийн эсвэл үл мэдэгдэх бүлэг → хоосон.
const LIST_SQL = `WITH RECURSIVE g AS (
    SELECT id FROM unit_groups WHERE tenant_id = $1 AND id = $3::uuid
    UNION
    SELECT c.id FROM unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = $1
  )
  ${SELECT}
   WHERE ($3::uuid IS NULL OR EXISTS (
           SELECT 1 FROM unit_group_members m JOIN g ON g.id = m.group_id
            WHERE m.tenant_id = $1 AND m.unit_id = u.id))
     AND ($4::timestamptz IS NULL OR u.updated_at >= $4::timestamptz)
     AND ($5::text IS NULL OR u.external_id = $5)
     AND ($6::timestamptz IS NULL OR (u.updated_at, u.id) > ($6::timestamptz, $7::uuid))
   ORDER BY u.updated_at, u.id
   LIMIT $8`;

const GET_SQL = `${SELECT} WHERE u.id = $3::uuid`;

function view(r: Row, fields: readonly Field[] | undefined): Partial<UnitView> {
  const full: UnitView = {
    id: r.id,
    external_id: r.external_id,
    name: r.name,
    plate_number: r.plate_number,
    vin: r.vin,
    type: r.type,
    active: r.status === 'active',
    group_ids: r.group_ids,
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

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Query() query: unknown,
  ): Promise<{ data: Partial<UnitView>[]; next_cursor: string | null }> {
    UnitsController.allow(p);
    const q = parse(ListQuery, query);
    const after = q.after === undefined ? null : decodeCursor(q.after);
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<Row>(LIST_SQL, [
        p.tenantId,
        p.userId,
        q.group_id ?? null,
        q.updated_since ?? null,
        q.external_id ?? null,
        after?.ts ?? null,
        after?.id ?? null,
        q.limit + 1,
      ]),
    );
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return {
      data: page.map((r) => view(r, q.fields)),
      next_cursor: rows.length > q.limit && last ? encodeCursor(last) : null,
    };
  }

  @Get(':unit_id')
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
