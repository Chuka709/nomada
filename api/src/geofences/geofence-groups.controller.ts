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
  Res,
  UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { AllowApiKey, reads } from '../auth/api-key';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { guardRuleUse } from '../common/rule-in-use';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';

// OpenAPI `listGeofenceGroups` … `deleteGeofenceGroup` (M01). Харах — `positions.view`, өөрчлөх — `geofences.edit`.
// Гишүүнчлэлийг бүлгээс (`add`/`remove`) эсвэл геозоноос (`Geofence.groups`) өөрчилнө.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const MAX_GEOFENCE_GROUPS = 200;
const MAX_MEMBER_CHANGES = 5000;

const COLS = `g.id::text AS id, g.name,
    (SELECT count(*)::int FROM geofence_group_members m WHERE m.tenant_id = g.tenant_id AND m.group_id = g.id)
      AS geofence_count, g.created_at, g.updated_at`;
const LIST_SQL = `SELECT ${COLS} FROM geofence_groups g WHERE g.tenant_id = $1 ORDER BY g.name, g.id`;
const GET_SQL = `SELECT ${COLS} FROM geofence_groups g WHERE g.tenant_id = $1 AND g.id = $2::uuid`;
const COUNT_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('geofence_groups:' || $1, 0))`;
const COUNT_SQL = 'SELECT count(*)::int AS n FROM geofence_groups WHERE tenant_id = $1';
const INSERT_SQL = 'INSERT INTO geofence_groups (tenant_id, name) VALUES ($1, $2) RETURNING id::text AS id';
// Нэр өөрчлөгдөөгүй ч мөрийг түгжиж, updated_at-ийг шинэчилнэ.
const UPDATE_SQL = `UPDATE geofence_groups SET name = coalesce($3, name) WHERE tenant_id = $1 AND id = $2::uuid RETURNING 1`;
const DELETE_SQL = 'DELETE FROM geofence_groups WHERE tenant_id = $1 AND id = $2::uuid RETURNING 1';
const LOCK_GEOFENCES_SQL = `SELECT 1 FROM geofences WHERE tenant_id = $1 AND id = ANY($2::uuid[])
   ORDER BY id FOR KEY SHARE`;
const ADD_SQL = `INSERT INTO geofence_group_members (tenant_id, group_id, geofence_id)
  SELECT $1, $2::uuid, x FROM unnest($3::uuid[]) AS x ON CONFLICT DO NOTHING`;
const REMOVE_SQL = `DELETE FROM geofence_group_members
   WHERE tenant_id = $1 AND group_id = $2::uuid AND geofence_id = ANY($3::uuid[])`;

const Name = z.string().trim().min(1, { error: 'name: хоосон байж болохгүй' }).max(200);
const Ids = z
  .array(z.string().toLowerCase().regex(UUID, { error: 'геозоны id: UUID биш' }))
  .max(MAX_MEMBER_CHANGES, { error: `нэг удаад ${String(MAX_MEMBER_CHANGES)}-аас ихгүй геозон` })
  .transform((a) => [...new Set(a)]);
const CreateBody = z.strictObject({ name: Name, geofence_ids: Ids.optional() });
const UpdateBody = z
  .strictObject({ name: Name.optional(), add: Ids.optional(), remove: Ids.optional() })
  .refine((b) => Object.keys(b).length > 0, { error: 'өөрчлөх талбар алга' })
  .refine((b) => !b.add?.some((id) => b.remove?.includes(id)), { error: 'add, remove: ижил геозон' });

interface GroupRow {
  id: string;
  name: string;
  geofence_count: number;
  created_at: Date;
  updated_at: Date;
}
export interface GeofenceGroupView extends Omit<GroupRow, 'created_at' | 'updated_at'> {
  created_at: string;
  updated_at: string;
}
const view = (r: GroupRow): GeofenceGroupView => ({
  ...r,
  created_at: r.created_at.toISOString(),
  updated_at: r.updated_at.toISOString(),
});

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}
function groupId(raw: string): string {
  const id = raw.toLowerCase();
  if (!UUID.test(id)) throw new BadRequestException('group_id: UUID биш');
  return id;
}
const nameTaken = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';

async function addMembers(tx: TenantTx, tenantId: string, id: string, geofences: string[]): Promise<void> {
  if (geofences.length === 0) return;
  // KEY SHARE: шалгаснаас хойш геозон зэрэг устахгүй.
  const found = await tx.query(LOCK_GEOFENCES_SQL, [tenantId, geofences]);
  if (found.length !== geofences.length) {
    throw new UnprocessableEntityException('Зарим геозон олдсонгүй (устгагдсан байж болно)');
  }
  await tx.query(ADD_SQL, [tenantId, id, geofences]);
}
async function load(tx: TenantTx, tenantId: string, id: string): Promise<GeofenceGroupView> {
  const [row] = await tx.query<GroupRow>(GET_SQL, [tenantId, id]);
  if (!row) throw new NotFoundException();
  return view(row);
}

@NeedsModule('alerts')
@Controller('v1/geofence-groups')
export class GeofenceGroupsController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  private static edit(p: Principal): void {
    if (!p.permissions.includes('geofences.edit')) throw new ForbiddenException();
  }

  @SupportView()
  @Get()
  @AllowApiKey('geofences:read', reads('geofences'))
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: GeofenceGroupView[] }> {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    const rows = await this.db.withTenant(p.tenantId, (tx) => tx.query<GroupRow>(LIST_SQL, [p.tenantId]));
    return { data: rows.map(view) };
  }

  @Post()
  @HttpCode(201)
  async create(
    @CurrentPrincipal() p: Principal,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<GeofenceGroupView> {
    GeofenceGroupsController.edit(p);
    const b = parse(CreateBody, body);
    return this.named(() =>
      this.db.withTenant(p.tenantId, async (tx) => {
        await tx.query(COUNT_LOCK_SQL, [p.tenantId]);
        const [c] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
        if ((c?.n ?? 0) >= MAX_GEOFENCE_GROUPS) {
          throw new ConflictException(`бүлэг ${String(MAX_GEOFENCE_GROUPS)}-аас олон байж болохгүй`);
        }
        const [row] = await tx.query<{ id: string }>(INSERT_SQL, [p.tenantId, b.name]);
        if (!row) throw new Error('бүлэг үүссэнгүй');
        await addMembers(tx, p.tenantId, row.id, b.geofence_ids ?? []);
        res.header('Location', `/v1/geofence-groups/${row.id}`);
        return load(tx, p.tenantId, row.id);
      }),
    );
  }

  @Patch(':group_id')
  async update(
    @CurrentPrincipal() p: Principal,
    @Param('group_id') raw: string,
    @Body() body: unknown,
  ): Promise<GeofenceGroupView> {
    GeofenceGroupsController.edit(p);
    const id = groupId(raw);
    const b = parse(UpdateBody, body);
    return this.named(() =>
      this.db.withTenant(p.tenantId, async (tx) => {
        const rows = await tx.query(UPDATE_SQL, [p.tenantId, id, b.name ?? null]);
        if (rows.length === 0) throw new NotFoundException();
        if (b.remove?.length) await tx.query(REMOVE_SQL, [p.tenantId, id, b.remove]);
        await addMembers(tx, p.tenantId, id, b.add ?? []);
        return load(tx, p.tenantId, id);
      }),
    );
  }

  @Delete(':group_id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('group_id') raw: string): Promise<void> {
    GeofenceGroupsController.edit(p);
    const id = groupId(raw);
    const rows = await guardRuleUse(() =>
      this.db.withTenant(p.tenantId, (tx) => tx.query(DELETE_SQL, [p.tenantId, id])),
    );
    if (rows.length === 0) throw new NotFoundException();
  }

  private async named<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (nameTaken(err)) throw new ConflictException('Ийм нэртэй бүлэг байна');
      throw err;
    }
  }
}
