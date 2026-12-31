import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PERMISSIONS, type Permission } from '../access/builtin-roles';
import type { Principal } from '../auth/principal';
import type { TenantTx } from '../db/with-tenant';

// Хэрэглэгч, үүрэг удирдах нийтлэг дүрэм (docs/07 «Эрхийн загвар»): `users.manage` эрхтэй, бүх машиныг харах хүн л
// удирдана; өөрт байхгүй эрхийг бусдад олгохгүй, тийм эрхтэй хүнийг өөрчлөхгүй; өөрийнхөө эрхийг өөрчлөхгүй. Сүүлийн
// дүрмээр байгууллага удирдах хүнгүй үлдэхгүй: өөрчлөгч нь өөрөө үргэлж үлдэнэ.

/** Ажилтанд олгож болох эрх. `orders.perform` нь зөвхөн жолоочийн аппынх. */
export const GRANTABLE = PERMISSIONS.filter((x) => x !== 'orders.perform');
/** Хоёр шатлалт нэвтрэлт зөвлөх эрх. Шаардах эсэхийг байгууллагын бодлого шийднэ (ADR-0048). */
const SENSITIVE: readonly string[] = ['users.manage', 'commands.send'];
export const suggestsMfa = (permissions: readonly string[]): boolean => permissions.some((x) => SENSITIVE.includes(x));

export function manage(p: Principal): void {
  if (!p.permissions.includes('users.manage') || p.unitAccess !== 'all') throw new ForbiddenException();
}

const LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('users:' || $1, 0))`;
const ACTOR_SQL = `SELECT ARRAY(SELECT rp.permission::text FROM role_permissions rp
    WHERE rp.tenant_id = u.tenant_id AND rp.role_id = u.role_id) AS permissions
  FROM users u WHERE u.tenant_id = $1 AND u.id = $2::uuid AND u.status = 'active' AND u.unit_access = 'all'`;
/** Байгууллагын бүх өөрчлөлт дараалалд орно; түгжээг хүлээх зуур өөрийн нь эрх хаагдсан байж болох тул дахин уншина. */
export async function lockAsManager(tx: TenantTx, p: Principal): Promise<readonly Permission[]> {
  await tx.query(LOCK_SQL, [p.tenantId]);
  const [me] = await tx.query<{ permissions: Permission[] }>(ACTOR_SQL, [p.tenantId, p.userId]);
  if (!me?.permissions.includes('users.manage')) throw new ForbiddenException();
  return me.permissions;
}

export const covers = (mine: readonly string[], theirs: readonly string[]): boolean => theirs.every((x) => mine.includes(x));

export interface RoleRow {
  id: string;
  name: string;
  builtin: string | null;
  permissions: Permission[];
}
const ROLE_SQL = `SELECT r.id::text AS id, r.name, r.builtin,
    ARRAY(SELECT rp.permission::text FROM role_permissions rp WHERE rp.tenant_id = r.tenant_id AND rp.role_id = r.id ORDER BY 1) AS permissions
  FROM roles r WHERE r.tenant_id = $1 AND r.id = $2::uuid AND r.builtin IS DISTINCT FROM 'driver'`;
export async function findRole(tx: TenantTx, p: Principal, id: string): Promise<RoleRow> {
  const [r] = await tx.query<RoleRow>(ROLE_SQL, [p.tenantId, id]);
  if (!r) throw new NotFoundException('Үүрэг олдсонгүй');
  return r;
}
/** Хүнд олгох үүрэг. */
export async function assignableRole(tx: TenantTx, p: Principal, mine: readonly string[], id: string): Promise<RoleRow> {
  const r = await findRole(tx, p, id).catch((err: unknown) => {
    throw err instanceof NotFoundException ? new BadRequestException('role_id: үүрэг олдсонгүй') : err;
  });
  if (!covers(mine, r.permissions)) throw new ForbiddenException('Өөрт байхгүй эрхтэй үүргийг олгох боломжгүй');
  return r;
}
