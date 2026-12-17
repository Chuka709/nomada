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
import type { TenantTx } from '../db/with-tenant';
import { queryUnitsPage, type UnitView } from './units.controller';

// OpenAPI `listGroups` / `getGroup` / `listGroupUnits` (M06, M09): машины бүлэг. Эрх `positions.view`.
// Харагдах бүлэг — `app.visible_unit_ids`-тэй ижил мод: бүх машин харах эрхтэйд tenant-ийн бүх бүлэг, бүлгээр
// хязгаарлагдсанд өөрт оноосон бүлэг ба дэд бүлгүүд. Харагдахгүй дээд бүлгийн ID-г задлахгүй (`parent_id` → null).
// `unit_count` — шууд гишүүн (дэд бүлгийнхийг оруулахгүй), устгагдаагүй машин.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const VISIBLE_CTE = `WITH RECURSIVE me AS (
    SELECT unit_access FROM users WHERE tenant_id = $1 AND id = $2 AND status = 'active'
  ), vis AS (
    SELECT g.id FROM unit_groups g, me WHERE g.tenant_id = $1 AND me.unit_access = 'all'
    UNION
    SELECT ug.group_id FROM user_unit_groups ug, me
     WHERE ug.tenant_id = $1 AND ug.user_id = $2 AND me.unit_access = 'groups'
    UNION
    SELECT c.id FROM unit_groups c JOIN vis ON c.parent_id = vis.id WHERE c.tenant_id = $1
  )`;

const SELECT = `SELECT g.id::text AS id, g.external_id, g.name,
         CASE WHEN g.parent_id IN (SELECT id FROM vis) THEN g.parent_id::text END AS parent_id,
         (SELECT count(*)::int FROM unit_group_members m JOIN units u ON u.tenant_id = m.tenant_id AND u.id = m.unit_id
           WHERE m.tenant_id = $1 AND m.group_id = g.id AND u.status <> 'deleted') AS unit_count,
         g.created_at, g.updated_at
    FROM unit_groups g JOIN vis ON vis.id = g.id
   WHERE g.tenant_id = $1`;

// Keyset: нэр, дараа нь id (нэр давхцаж болно).
const LIST_SQL = `${VISIBLE_CTE}
  ${SELECT}
     AND ($3::text IS NULL OR (g.name, g.id) > ($3::text, $4::uuid))
   ORDER BY g.name, g.id
   LIMIT $5`;

const GET_SQL = `${VISIBLE_CTE} ${SELECT} AND g.id = $3::uuid`;

interface GroupRow {
  id: string;
  external_id: string | null;
  name: string;
  parent_id: string | null;
  unit_count: number;
  created_at: Date;
  updated_at: Date;
}
export interface GroupView extends Omit<GroupRow, 'created_at' | 'updated_at'> {
  created_at: string;
  updated_at: string;
}

const view = (r: GroupRow): GroupView => ({
  ...r,
  created_at: r.created_at.toISOString(),
  updated_at: r.updated_at.toISOString(),
});

const PageQuery = z.object({
  after: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});
const UnitsQuery = PageQuery.extend({
  recursive: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}

const encodeCursor = (r: GroupRow): string => Buffer.from(JSON.stringify([r.name, r.id]), 'utf8').toString('base64url');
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

function groupId(raw: string): string {
  const id = raw.toLowerCase();
  if (!UUID.test(id)) throw new BadRequestException('group_id: UUID биш');
  return id;
}

async function visibleGroup(tx: TenantTx, p: Principal, id: string): Promise<GroupRow | undefined> {
  const rows = await tx.query<GroupRow>(GET_SQL, [p.tenantId, p.userId, id]);
  return rows[0];
}

@Controller('v1/groups')
export class GroupsController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  private static allow(p: Principal): void {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Query() query: unknown,
  ): Promise<{ data: GroupView[]; next_cursor: string | null }> {
    GroupsController.allow(p);
    const q = parse(PageQuery, query);
    const after = q.after === undefined ? null : decodeCursor(q.after);
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<GroupRow>(LIST_SQL, [p.tenantId, p.userId, after?.name ?? null, after?.id ?? null, q.limit + 1]),
    );
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return { data: page.map(view), next_cursor: rows.length > q.limit && last ? encodeCursor(last) : null };
  }

  @Get(':group_id')
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal, @Param('group_id') raw: string): Promise<GroupView> {
    GroupsController.allow(p);
    const id = groupId(raw);
    const row = await this.db.withTenant(p.tenantId, (tx) => visibleGroup(tx, p, id));
    if (!row) throw new NotFoundException();
    return view(row);
  }

  @Get(':group_id/units')
  @Header('Cache-Control', 'no-store')
  async units(
    @CurrentPrincipal() p: Principal,
    @Param('group_id') raw: string,
    @Query() query: unknown,
  ): Promise<{ data: Partial<UnitView>[]; next_cursor: string | null }> {
    GroupsController.allow(p);
    const id = groupId(raw);
    const q = parse(UnitsQuery, query);
    const page = await this.db.withTenant(p.tenantId, async (tx) => {
      // Харагдахгүй бүлэг → 404 (хоосон жагсаалт биш — бүлэг байгаа эсэхийг ч задлахгүй, бусад tenant-тай адил).
      if (!(await visibleGroup(tx, p, id))) return null;
      return queryUnitsPage(tx, p, { groupId: id, recursive: q.recursive, after: q.after, limit: q.limit });
    });
    if (!page) throw new NotFoundException();
    return page;
  }
}
