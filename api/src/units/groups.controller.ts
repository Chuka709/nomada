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
} from '@nestjs/common';
import { z } from 'zod';
import { AllowApiKey, reads } from '../auth/api-key';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { guardRuleUse } from '../common/rule-in-use';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { queryUnitsPage, UNIT_READS, type UnitView } from './units.controller';

// OpenAPI `listGroups` / `getGroup` / `listGroupUnits` (M06, M09): машины бүлэг. Эрх `positions.view`.
// Бичих (`createGroup` / `updateGroup` / `deleteGroup` / `addGroupUnits` / `removeGroupUnit`) — `units.configure`,
// зөвхөн харагдах бүлэг, машин дээр. Модыг өөрчлөх үйлдлүүд tenant-ийн advisory lock-оор дараалж, давталт үүсэхгүй.
// Харагдах бүлэг — `app.visible_unit_ids`-тэй ижил мод: бүх машин харах эрхтэйд tenant-ийн бүх бүлэг, бүлгээр
// хязгаарлагдсанд өөрт оноосон бүлэг ба дэд бүлгүүд. Харагдахгүй дээд бүлгийн ID-г задлахгүй (`parent_id` → null).
// `unit_count` — шууд гишүүн (дэд бүлгийнхийг оруулахгүй), устгагдаагүй машин.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const VISIBLE_CTE = `WITH RECURSIVE me AS (
    SELECT unit_access FROM users WHERE tenant_id = $1 AND id = $2 AND status = 'active'
    UNION ALL
    -- API түлхүүр: $2 нь түлхүүрийн id.
    SELECT unit_access FROM api_keys WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL
  ), vis AS (
    SELECT g.id FROM unit_groups g, me WHERE g.tenant_id = $1 AND me.unit_access = 'all'
    UNION
    SELECT ug.group_id FROM user_unit_groups ug, me
     WHERE ug.tenant_id = $1 AND ug.user_id = $2 AND me.unit_access = 'groups'
    UNION
    SELECT kg.group_id FROM api_key_groups kg, me
     WHERE kg.tenant_id = $1 AND kg.api_key_id = $2 AND me.unit_access = 'groups'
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

export const MAX_GROUPS = 1000;

const TREE_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('unit_groups:' || $1, 0))`;
const COUNT_SQL = 'SELECT count(*)::int AS n FROM unit_groups WHERE tenant_id = $1';
// Хэрэглэгчид шууд оноосон бүлэг (бүлгээр хязгаарлагдсан хэрэглэгчийн эрхийн үндэс).
const GRANTED_SQL = 'SELECT 1 FROM user_unit_groups WHERE tenant_id = $1 AND user_id = $2 AND group_id = $3::uuid';
// $3 бүлгийн мод ($3 өөрөө ба бүх дэд бүлэг) $4-ийг агуулах эсэх — шинэ дээд бүлэг нь давталт үүсгэх эсэх.
const IN_SUBTREE_SQL = `WITH RECURSIVE d AS (
    SELECT id FROM unit_groups WHERE tenant_id = $1 AND id = $2::uuid
    UNION
    SELECT c.id FROM unit_groups c JOIN d ON c.parent_id = d.id WHERE c.tenant_id = $1
  ) SELECT EXISTS (SELECT 1 FROM d WHERE id = $3::uuid) AS hit`;
const HAS_CHILDREN_SQL = 'SELECT EXISTS (SELECT 1 FROM unit_groups WHERE tenant_id = $1 AND parent_id = $2::uuid) AS hit';
const INSERT_SQL = `INSERT INTO unit_groups (tenant_id, parent_id, external_id, name)
  VALUES ($1, $2::uuid, $3, $4) RETURNING id::text AS id`;
const UPDATE_SQL = `UPDATE unit_groups SET
         name        = CASE WHEN 'name'        = ANY($3::text[]) THEN $4 ELSE name END,
         parent_id   = CASE WHEN 'parent_id'   = ANY($3::text[]) THEN $5::uuid ELSE parent_id END,
         external_id = CASE WHEN 'external_id' = ANY($3::text[]) THEN $6 ELSE external_id END
   WHERE tenant_id = $1 AND id = $2::uuid`;
const DELETE_SQL = 'DELETE FROM unit_groups WHERE tenant_id = $1 AND id = $2::uuid';
const VISIBLE_UNITS_SQL = `SELECT v.unit_id::text AS id FROM app.visible_unit_ids($1) v
   WHERE v.unit_id = ANY($2::uuid[])`;
const ADD_MEMBERS_SQL = `INSERT INTO unit_group_members (tenant_id, group_id, unit_id)
  SELECT $1, $2::uuid, u FROM unnest($3::uuid[]) AS u
  ON CONFLICT DO NOTHING RETURNING 1`;
const REMOVE_MEMBER_SQL = `DELETE FROM unit_group_members
   WHERE tenant_id = $1 AND group_id = $2::uuid AND unit_id = $3::uuid RETURNING 1`;

const uuid = z
  .string()
  .transform((v) => v.toLowerCase())
  .pipe(z.string().regex(UUID, { error: 'UUID биш' }));
const GROUP_SHAPE = {
  name: z.string().trim().min(1, { error: 'name: хоосон байж болохгүй' }).max(200),
  parent_id: uuid.nullable(),
  external_id: z.string().trim().min(1).max(128).nullable(),
};
const CreateBody = z.strictObject({
  name: GROUP_SHAPE.name,
  parent_id: GROUP_SHAPE.parent_id.optional(),
  external_id: GROUP_SHAPE.external_id.optional(),
});
const UpdateBody = z
  .strictObject(GROUP_SHAPE)
  .partial()
  .refine((b) => Object.keys(b).length > 0, { error: 'өөрчлөх талбар алга' });
const MembersBody = z.strictObject({
  unit_ids: z
    .array(uuid)
    .min(1)
    .max(500)
    .refine((a) => new Set(a).size === a.length, { error: 'unit_ids: давхардсан' }),
});

const isUniqueViolation = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === '23505';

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

  private static configure(p: Principal): void {
    if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
  }

  /** Шинэ дээд бүлэг: харагдах байх; `null` (үндсэн түвшин) — зөвхөн бүх машин харах эрхтэйд. */
  private static async checkParent(tx: TenantTx, p: Principal, parent: string | null): Promise<void> {
    if (parent === null) {
      if (p.unitAccess !== 'all') {
        throw new BadRequestException('parent_id: таны эрх бүлгээр хязгаарлагдсан тул дээд бүлэг заавал');
      }
      return;
    }
    if (!(await visibleGroup(tx, p, parent))) throw new BadRequestException('parent_id: үл мэдэгдэх бүлэг');
  }

  /** Бүлгээр хязгаарлагдсан хэрэглэгч өөрт оноосон бүлгээ устгах, зөөх боломжгүй (эрхээ алдахаас сэргийлнэ). */
  private static async guardGranted(tx: TenantTx, p: Principal, id: string): Promise<void> {
    if (p.unitAccess === 'all') return;
    if ((await tx.query(GRANTED_SQL, [p.tenantId, p.userId, id])).length > 0) {
      throw new ForbiddenException('Таны эрхийн бүлгийг зөөх, устгах боломжгүй');
    }
  }

  @Post()
  @HttpCode(201)
  async create(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<GroupView> {
    GroupsController.configure(p);
    const b = parse(CreateBody, body);
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        await tx.query(TREE_LOCK_SQL, [p.tenantId]);
        await GroupsController.checkParent(tx, p, b.parent_id ?? null);
        const [c] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
        if ((c?.n ?? 0) >= MAX_GROUPS) throw new ConflictException(`бүлэг ${String(MAX_GROUPS)}-аас олон байж болохгүй`);
        const [row] = await tx.query<{ id: string }>(INSERT_SQL, [
          p.tenantId,
          b.parent_id ?? null,
          b.external_id ?? null,
          b.name,
        ]);
        const g = row && (await visibleGroup(tx, p, row.id));
        // Дээд бүлэг харагдах тул шинэ бүлэг ч харагдана; эс бөгөөс transaction буцна.
        if (!g) throw new Error('шинэ бүлэг харагдсангүй');
        return view(g);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('external_id: давхардсан');
      throw err;
    }
  }

  @Patch(':group_id')
  async update(
    @CurrentPrincipal() p: Principal,
    @Param('group_id') raw: string,
    @Body() body: unknown,
  ): Promise<GroupView> {
    GroupsController.configure(p);
    const id = groupId(raw);
    const b = parse(UpdateBody, body);
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        await tx.query(TREE_LOCK_SQL, [p.tenantId]);
        if (!(await visibleGroup(tx, p, id))) throw new NotFoundException();
        if (b.parent_id !== undefined) {
          await GroupsController.guardGranted(tx, p, id);
          await GroupsController.checkParent(tx, p, b.parent_id);
          if (b.parent_id !== null) {
            const [c] = await tx.query<{ hit: boolean }>(IN_SUBTREE_SQL, [p.tenantId, id, b.parent_id]);
            if (c?.hit) throw new BadRequestException('parent_id: бүлгийг өөрийн дэд бүлэгт оруулах боломжгүй');
          }
        }
        await tx.query(UPDATE_SQL, [
          p.tenantId,
          id,
          Object.keys(b),
          b.name ?? null,
          b.parent_id ?? null,
          b.external_id ?? null,
        ]);
        const g = await visibleGroup(tx, p, id);
        if (!g) throw new Error('бүлэг харагдсангүй');
        return view(g);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('external_id: давхардсан');
      throw err;
    }
  }

  @Delete(':group_id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('group_id') raw: string): Promise<void> {
    GroupsController.configure(p);
    const id = groupId(raw);
    await this.db.withTenant(p.tenantId, async (tx) => {
      await tx.query(TREE_LOCK_SQL, [p.tenantId]);
      if (!(await visibleGroup(tx, p, id))) throw new NotFoundException();
      await GroupsController.guardGranted(tx, p, id);
      const [c] = await tx.query<{ hit: boolean }>(HAS_CHILDREN_SQL, [p.tenantId, id]);
      if (c?.hit) throw new ConflictException('Дэд бүлэгтэй бүлгийг устгах боломжгүй. Эхлээд дэд бүлгүүдийг зөөх эсвэл устгана уу');
      // Гишүүнчлэл ба хэрэглэгчийн бүлгийн эрх FK-аар (ON DELETE CASCADE) хамт устна; машинууд хэвээр.
      await guardRuleUse(() => tx.query(DELETE_SQL, [p.tenantId, id]));
    });
  }

  @Post(':group_id/units')
  @HttpCode(200)
  async addUnits(
    @CurrentPrincipal() p: Principal,
    @Param('group_id') raw: string,
    @Body() body: unknown,
  ): Promise<{ added: number }> {
    GroupsController.configure(p);
    const id = groupId(raw);
    const b = parse(MembersBody, body);
    return this.db.withTenant(p.tenantId, async (tx) => {
      // Зэрэг устгалттай дараалуулна (эс бөгөөс FK алдаа → 500).
      await tx.query(TREE_LOCK_SQL, [p.tenantId]);
      if (!(await visibleGroup(tx, p, id))) throw new NotFoundException();
      const vis = await tx.query<{ id: string }>(VISIBLE_UNITS_SQL, [p.userId, b.unit_ids]);
      const seen = new Set(vis.map((r) => r.id));
      const unknown = b.unit_ids.filter((u) => !seen.has(u));
      if (unknown.length > 0) throw new BadRequestException(`unit_ids: үл мэдэгдэх машин ${unknown.join(', ')}`);
      const res = await tx.query(ADD_MEMBERS_SQL, [p.tenantId, id, b.unit_ids]);
      return { added: res.length };
    });
  }

  @Delete(':group_id/units/:unit_id')
  @HttpCode(204)
  async removeUnit(
    @CurrentPrincipal() p: Principal,
    @Param('group_id') raw: string,
    @Param('unit_id') rawUnit: string,
  ): Promise<void> {
    GroupsController.configure(p);
    const id = groupId(raw);
    const unit = uuid.safeParse(rawUnit);
    if (!unit.success) throw new BadRequestException('unit_id: UUID биш');
    await this.db.withTenant(p.tenantId, async (tx) => {
      if (!(await visibleGroup(tx, p, id))) throw new NotFoundException();
      const vis = await tx.query(VISIBLE_UNITS_SQL, [p.userId, [unit.data]]);
      if (vis.length === 0) throw new NotFoundException();
      const res = await tx.query(REMOVE_MEMBER_SQL, [p.tenantId, id, unit.data]);
      if (res.length === 0) throw new NotFoundException();
    });
  }

  @SupportView()
  @Get()
  @AllowApiKey('units:read', reads('groups'))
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

  @SupportView()
  @Get(':group_id')
  @AllowApiKey('units:read', reads('groups'))
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal, @Param('group_id') raw: string): Promise<GroupView> {
    GroupsController.allow(p);
    const id = groupId(raw);
    const row = await this.db.withTenant(p.tenantId, (tx) => visibleGroup(tx, p, id));
    if (!row) throw new NotFoundException();
    return view(row);
  }

  @SupportView()
  @Get(':group_id/units')
  @AllowApiKey('units:read', UNIT_READS)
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
