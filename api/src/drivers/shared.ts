import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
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

const VISIBLE_SQL = 'SELECT 1 FROM app.visible_driver_ids($1) WHERE driver_id = $2::uuid';
/** Хэрэглэгчид харагдахгүй жолооч — 404. */
export async function requireDriver(tx: TenantTx, p: Principal, id: string): Promise<void> {
  if ((await tx.query(VISIBLE_SQL, [p.userId, id])).length === 0) throw new NotFoundException();
}
