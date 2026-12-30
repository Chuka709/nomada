import { Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Inject, Param, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import type { Permission } from '../access/builtin-roles';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { parse, pathId } from '../drivers/shared';
import { UserIdp } from '../idp/user-idp';
import { covers, findRole, GRANTABLE, lockAsManager, manage, needsMfa, type RoleRow } from './access';

// OpenAPI `listRoles` … `deleteRole` (M09): анхны үүргийг өөрчлөхгүй, байгууллага өөрийн үүргийг эрхийн жагсаалтаас угсарна.

export const MAX_ROLES = 50;
// Хоёр шатлалт шаардах эрх нэмэхэд гишүүн бүрийг Keycloak-д тэмдэглэнэ: нэг хүсэлтийн хугацаанд багтах тоо.
const MAX_MFA_SYNC = 20;

const FIELDS = {
  name: z.string().trim().min(1, { error: 'name: хоосон байж болохгүй' }).max(100, { error: 'name: 100 тэмдэгтээс урт' }),
  permissions: z
    .array(z.enum(GRANTABLE, { error: 'permissions: үл мэдэгдэх эрх' }))
    .min(1, { error: 'permissions: дор хаяж нэгийг сонгоно' })
    .transform((v) => GRANTABLE.filter((x) => v.includes(x))),
};
const CreateBody = z.strictObject(FIELDS);
const UpdateBody = z
  .strictObject(FIELDS)
  .partial()
  .refine((b) => Object.keys(b).length > 0, { error: 'өөрчлөх талбар алга' });

const LIST_SQL = `SELECT r.id::text AS id, r.name, r.builtin,
    ARRAY(SELECT rp.permission::text FROM role_permissions rp WHERE rp.tenant_id = r.tenant_id AND rp.role_id = r.id ORDER BY 1) AS permissions,
    (SELECT count(*)::int FROM users u WHERE u.tenant_id = r.tenant_id AND u.role_id = r.id AND u.kind = 'staff') AS users
  FROM roles r WHERE r.tenant_id = $1 AND r.builtin IS DISTINCT FROM 'driver'
 ORDER BY array_position(ARRAY['owner', 'fleet_manager', 'dispatcher', 'accountant', 'viewer'], r.builtin), r.name`;
const COUNT_SQL = 'SELECT count(*)::int AS n FROM roles WHERE tenant_id = $1';
const USED_SQL = 'SELECT count(*)::int AS n FROM users WHERE tenant_id = $1 AND role_id = $2::uuid';
const MEMBERS_SQL = `SELECT idp_subject AS subject FROM users
  WHERE tenant_id = $1 AND role_id = $2::uuid AND status = 'active' AND idp_subject IS NOT NULL ORDER BY 1`;
const MINE_SQL = 'SELECT 1 FROM users WHERE tenant_id = $1 AND id = $2::uuid AND role_id = $3::uuid';
const INSERT_SQL = 'INSERT INTO roles (tenant_id, name) VALUES ($1, $2) RETURNING id::text AS id';
const RENAME_SQL = 'UPDATE roles SET name = $3 WHERE tenant_id = $1 AND id = $2::uuid';
const DELETE_SQL = 'DELETE FROM roles WHERE tenant_id = $1 AND id = $2::uuid';
const DROP_SQL = 'DELETE FROM role_permissions WHERE tenant_id = $1 AND role_id = $2::uuid AND NOT (permission::text = ANY($3::text[]))';
const ADD_SQL = `INSERT INTO role_permissions (tenant_id, role_id, permission)
  SELECT $1, $2::uuid, x FROM unnest($3::text[]) x ON CONFLICT DO NOTHING`;

export interface RoleView extends RoleRow {
  users: number;
  /** Өөрийн эрхээс хэтрэхгүй, өөрийн биш, байгууллагын үүсгэсэн үүрэг. */
  editable: boolean;
  mfa_required: boolean;
}

@Controller('v1/roles')
export class RolesController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(UserIdp) private readonly idp: UserIdp,
  ) {}

  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: RoleView[] }> {
    manage(p);
    return { data: await this.db.withTenant(p.tenantId, (tx) => all(tx, p)) };
  }

  @Post()
  @HttpCode(201)
  async create(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<RoleView> {
    manage(p);
    const b = parse(CreateBody, body);
    return named(() =>
      this.db.withTenant(p.tenantId, async (tx) => {
        within(await lockAsManager(tx, p), b.permissions);
        const [c] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
        if ((c?.n ?? 0) >= MAX_ROLES) throw new ConflictException(`Үүрэг ${String(MAX_ROLES)}-аас олон байж болохгүй`);
        const [r] = await tx.query<{ id: string }>(INSERT_SQL, [p.tenantId, b.name]);
        if (!r) throw new Error('үүрэг үүссэнгүй');
        await tx.query(ADD_SQL, [p.tenantId, r.id, b.permissions]);
        return one(tx, p, r.id);
      }),
    );
  }

  @Patch(':role_id')
  async update(@CurrentPrincipal() p: Principal, @Param('role_id') raw: string, @Body() body: unknown): Promise<RoleView> {
    manage(p);
    const id = pathId(raw);
    const b = parse(UpdateBody, body);
    const members = await this.db.withTenant(p.tenantId, (tx) => check(tx, p, id, b.permissions));
    if (members.length > MAX_MFA_SYNC) {
      throw new ConflictException(`Энэ эрхийг ${String(MAX_MFA_SYNC)}-оос олон хүнтэй үүрэгт нэмэхгүй. Шинэ үүрэг үүсгэнэ үү`);
    }
    // Эхлээд Keycloak: хоёр шатлалт шаардаагүй хүнд эрх нь түрүүлж очихгүй.
    for (let i = 0; i < members.length; i += 5) await Promise.all(members.slice(i, i + 5).map((s) => this.idp.requireMfa(s)));
    return named(() =>
      this.db.withTenant(p.tenantId, async (tx) => {
        if ((await check(tx, p, id, b.permissions)).some((s) => !members.includes(s))) {
          throw new ConflictException('Энэ хооронд өөр хүн өөрчилсөн байна. Дахин оролдоно уу');
        }
        if (b.name !== undefined) await tx.query(RENAME_SQL, [p.tenantId, id, b.name]);
        if (b.permissions) {
          await tx.query(DROP_SQL, [p.tenantId, id, b.permissions]);
          await tx.query(ADD_SQL, [p.tenantId, id, b.permissions]);
        }
        return one(tx, p, id);
      }),
    );
  }

  @Delete(':role_id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('role_id') raw: string): Promise<void> {
    manage(p);
    const id = pathId(raw);
    await this.db.withTenant(p.tenantId, async (tx) => {
      await own(tx, p, id);
      const [c] = await tx.query<{ n: number }>(USED_SQL, [p.tenantId, id]);
      if ((c?.n ?? 0) > 0) throw new ConflictException('Энэ үүрэгтэй хэрэглэгч байна. Эхлээд өөр үүрэг олгоно уу');
      await tx.query(DELETE_SQL, [p.tenantId, id]);
    });
  }
}

async function all(tx: TenantTx, p: Principal): Promise<RoleView[]> {
  const rows = await tx.query<RoleRow & { users: number }>(LIST_SQL, [p.tenantId]);
  return rows.map((r) => ({
    ...r,
    editable: r.builtin === null && r.id !== p.role.id && covers(p.permissions, r.permissions),
    mfa_required: needsMfa(r.permissions),
  }));
}
async function one(tx: TenantTx, p: Principal, id: string): Promise<RoleView> {
  const r = (await all(tx, p)).find((x) => x.id === id);
  if (!r) throw new Error('үүрэг олдсонгүй');
  return r;
}
function within(mine: readonly string[], permissions: readonly Permission[]): void {
  if (!covers(mine, permissions)) throw new ForbiddenException('Өөрт байхгүй эрхийг үүрэгт өгөх боломжгүй');
}
/** Түгжээтэй, дуудагчийн өөрчилж чадах үүрэг. */
async function own(tx: TenantTx, p: Principal, id: string): Promise<{ role: RoleRow; mine: readonly Permission[] }> {
  const mine = await lockAsManager(tx, p);
  const role = await findRole(tx, p, id);
  if (role.builtin !== null) throw new ConflictException('Анхны үүргийг өөрчлөхгүй. Хуулж шинээр үүсгэнэ үү');
  within(mine, role.permissions);
  if ((await tx.query(MINE_SQL, [p.tenantId, p.userId, id])).length > 0) throw new ForbiddenException('Өөрийнхөө эрхийг өөрчлөх боломжгүй');
  return { role, mine };
}
/** Хоёр шатлалт шинээр шаардах гишүүдийн `sub`. */
async function check(tx: TenantTx, p: Principal, id: string, next: readonly Permission[] | undefined): Promise<string[]> {
  const { role, mine } = await own(tx, p, id);
  if (!next) return [];
  within(mine, next);
  if (!needsMfa(next) || needsMfa(role.permissions)) return [];
  return (await tx.query<{ subject: string }>(MEMBERS_SQL, [p.tenantId, id])).map((m) => m.subject);
}

async function named<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (typeof err === 'object' && err !== null && 'code' in err && err.code === '23505') throw new ConflictException('Ийм нэртэй үүрэг байна');
    throw err;
  }
}
