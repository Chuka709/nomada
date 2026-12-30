import { BadRequestException, Body, Controller, Get, Header, Inject, Put, UnprocessableEntityException } from '@nestjs/common';
import { z } from 'zod';
import type { Permission } from '../access/builtin-roles';
import type { Flag } from '../access/flags';
import type { Module } from '../access/modules';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { AllowInactiveTenant, CurrentPrincipal, type Principal, SupportView, type TenantStatus } from './principal';

/** OpenAPI `MyPreferences`. */
export interface PreferencesView {
  /** Үйлчилж байгаа нь: өөрийнх эсвэл байгууллагынх. */
  timezone: string;
  own_timezone: string | null;
  organization_timezone: string;
}

/** OpenAPI `Me` (schemas/openapi/v1/components/resources.yaml) — гэрээний бусад талбартай адил snake_case. */
export interface MeResponse {
  tenant_id: string;
  user_id: string;
  email: string;
  display_name: string;
  role: Principal['role'];
  unit_access: Principal['unitAccess'];
  permissions: Permission[];
  modules: Module[];
  flags: Flag[];
  tenant_status: TenantStatus;
  preferences: PreferencesView;
  session_id: string | null;
  support_view: { staff_name: string; expires_at: Date } | null;
}

/** IANA нэр л: PostgreSQL `XYZ+7` мэт POSIX бичлэгийг ч зөвшөөрдөг, хөтөч танихгүй. */
export function isTimezone(name: string): boolean {
  if (name !== 'UTC' && !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){1,2}$/.test(name)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

const PreferencesBody = z.strictObject({
  timezone: z.string().max(64).refine(isTimezone, { error: 'timezone: IANA нэр (жишээ нь Asia/Hovd) эсвэл null' }).nullable(),
});
const GET_SQL = `SELECT coalesce(u.timezone, t.timezone) AS timezone, u.timezone AS own_timezone, t.timezone AS organization_timezone
    FROM users u JOIN tenants t ON t.id = u.tenant_id WHERE u.tenant_id = $1 AND u.id = $2`;
const PUT_SQL = 'UPDATE users SET timezone = $3 WHERE tenant_id = $1 AND id = $2';

async function preferences(tx: TenantTx, p: Principal): Promise<PreferencesView> {
  const [row] = await tx.query<PreferencesView & Record<string, unknown>>(GET_SQL, [p.tenantId, p.userId]);
  if (!row) throw new Error('preferences: нэвтэрсэн хэрэглэгчийн мөр алга');
  return row;
}

// Нэвтэрсэн хэрэглэгч өөрийгөө: вэб нь цэс, товчийг эрхээр харуулахад (эрхийн шалгалт нь API-д).
@Controller('v1/me')
export class MeController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @SupportView()
  @Get()
  @AllowInactiveTenant()
  @Header('Cache-Control', 'no-store')
  async me(@CurrentPrincipal() p: Principal): Promise<MeResponse> {
    return {
      tenant_id: p.tenantId,
      user_id: p.userId,
      email: p.email,
      display_name: p.displayName,
      role: p.role,
      unit_access: p.unitAccess,
      permissions: p.permissions,
      modules: p.modules,
      flags: p.flags,
      tenant_status: p.tenantStatus,
      preferences: await this.db.withTenant(p.tenantId, (tx) => preferences(tx, p)),
      session_id: p.sessionId ?? null,
      support_view: p.supportView ? { staff_name: p.supportView.staffName, expires_at: p.supportView.expiresAt } : null,
    };
  }

  @Put('preferences')
  @Header('Cache-Control', 'no-store')
  async setPreferences(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<PreferencesView> {
    const r = PreferencesBody.safeParse(body);
    if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        await tx.query(PUT_SQL, [p.tenantId, p.userId, r.data.timezone]);
        return preferences(tx, p);
      });
    } catch (err) {
      // Node-ийн цагийн бүсийн сан PostgreSQL-ийнхээс шинэ байж болно.
      if ((err as { code?: unknown }).code === '22023') throw new UnprocessableEntityException('Энэ цагийн бүсийг систем танихгүй байна');
      throw err;
    }
  }
}
