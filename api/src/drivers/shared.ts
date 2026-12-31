import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import type { Permission } from '../access/builtin-roles';
import type { Principal } from '../auth/principal';
import type { TenantTx } from '../db/with-tenant';

export function need(p: Principal, perm: Extract<Permission, 'drivers.view' | 'drivers.manage'>): void {
  if (!p.permissions.includes(perm)) throw new ForbiddenException();
}

export function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}

const Id = z.uuid();
/** Замын ID. Буруу хэлбэр — байхгүйтэй адил. */
export function pathId(raw: string): string {
  const r = Id.safeParse(raw);
  if (!r.success) throw new NotFoundException();
  return r.data.toLowerCase();
}

// Оноолт өөрчлөх бүх зам эхлээд үүнийг авна (app.assign_driver-тэй ижил түгжээ): мөрийн түгжээнүүд нэг дарааллаар
// авагдаж, харагдах эрхийн шалгалт ба бичилтийн хооронд оноолт өөрчлөгдөхгүй.
const LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('driver_assignments:' || $1, 0))`;
export async function lockAssignments(tx: TenantTx, tenantId: string): Promise<void> {
  await tx.query(LOCK_SQL, [tenantId]);
}

// Хэрэглэгчид харагдахгүй машин дахь ($4-өөс хойш үргэлжилсэн) оноолт; устгасан машиныг тооцохгүй.
const HIDDEN_SQL = `SELECT 1 FROM driver_assignments a
    JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id AND u.status <> 'deleted'
   WHERE a.tenant_id = $1 AND a.driver_id = $3::uuid AND (a.ended_at IS NULL OR a.ended_at > $4::timestamptz)
     AND a.unit_id NOT IN (SELECT unit_id FROM app.visible_unit_ids($2))
   LIMIT 1`;
/** Өөр бүлгийн машинд яваа жолоочийг тэндээс нь далдуур авахгүй: 409. `since` null — зөвхөн одоогийн оноолт. */
export async function refuseHiddenUnit(tx: TenantTx, p: Principal, driver: string, since: string | null): Promise<void> {
  if ((await tx.query(HIDDEN_SQL, [p.tenantId, p.userId, driver, since])).length > 0) {
    throw new ConflictException('Жолооч танд харагдахгүй машинд оноогдсон байна');
  }
}

const VISIBLE_SQL = 'SELECT 1 FROM app.visible_driver_ids($1) WHERE driver_id = $2::uuid';
/** Хэрэглэгчид харагдахгүй жолооч — 404. */
export async function requireDriver(tx: TenantTx, p: Principal, id: string): Promise<void> {
  if ((await tx.query(VISIBLE_SQL, [p.userId, id])).length === 0) throw new NotFoundException();
}

/** `d` жолоочийн одоогийн машины нэр, дугаар `$4`-т таарах; `$2` хэрэглэгчид харагдах машинаар л. Зай хамаагүй. */
export const UNIT_MATCHES = `EXISTS (SELECT 1 FROM driver_assignments ma JOIN units mu ON mu.tenant_id = ma.tenant_id AND mu.id = ma.unit_id
            WHERE ma.tenant_id = d.tenant_id AND ma.driver_id = d.id AND ma.ended_at IS NULL AND mu.status <> 'deleted'
              AND mu.id IN (SELECT unit_id FROM app.visible_unit_ids($2))
              AND (replace(mu.name, ' ', '') ILIKE replace($4, ' ', '') OR replace(mu.plate_number, ' ', '') ILIKE replace($4, ' ', '')))`;
