import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC } from '../auth/principal';
import { InvalidTokenError, TokenVerifier, TokenVerifierUnavailableError } from '../auth/token-verifier';
import { PlatformDbService } from '../db/platform-db.service';
import { isStaffRole, permissionsOf, type StaffPermission, type StaffRole } from './staff-roles';

export const STAFF_TOKEN_VERIFIER = Symbol('STAFF_TOKEN_VERIFIER');

/** Нэвтэрсэн платформын ажилтан: `nomada-staff` realm-ийн `sub` → platform.staff (идэвхтэй). */
export interface StaffPrincipal {
  staffId: string;
  sub: string;
  email: string;
  displayName: string;
  role: StaffRole;
  permissions: StaffPermission[];
}

interface StaffRequest {
  headers: Record<string, string | string[] | undefined>;
  staff?: StaffPrincipal;
}

interface StaffRow {
  id: string;
  email: string;
  display_name: string;
  role: string;
}

const BEARER = /^[Bb][Ee][Aa][Rr][Ee][Rr] ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;
const REQUIRED = 'nomada:staffPermission';
const ANY = 'any';

/** Endpoint-д шаардлагатай ажилтны эрх (guard шалгана; байхгүй бол 403). */
export const RequireStaff = (permission: StaffPermission): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED, permission);
/** Идэвхтэй ажилтан бүрд нээлттэй (өөрийн мэдээлэл). */
export const AnyStaff = (): MethodDecorator => SetMetadata(REQUIRED, ANY);

export const CurrentStaff = createParamDecorator((_: unknown, ctx: ExecutionContext): StaffPrincipal => {
  const { staff } = ctx.switchToHttp().getRequest<StaffRequest>();
  if (!staff) throw new Error('CurrentStaff: guard staff бөглөөгүй');
  return staff;
});

/**
 * Админ API-ийн глобал guard (ADR-0016). Зөвхөн `nomada-staff` realm-ийн token (iss/aud нь admin-ийнх,
 * `tenant_id` claim-гүй). 401 — token алга/хүчингүй; 403 — идэвхтэй ажилтан биш эсвэл эрх хүрэхгүй;
 * 503 — JWKS хүрэхгүй.
 */
@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(STAFF_TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
    @Inject(PlatformDbService) private readonly db: PlatformDbService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const req = ctx.switchToHttp().getRequest<StaffRequest>();
    const header = req.headers.authorization;
    const token = typeof header === 'string' ? BEARER.exec(header)?.[1] : undefined;
    if (!token) throw unauthorized(ctx);

    let sub;
    try {
      ({ sub } = await this.verifier.verifyTenantless(token));
    } catch (err) {
      if (err instanceof InvalidTokenError) throw unauthorized(ctx, 'invalid_token');
      if (err instanceof TokenVerifierUnavailableError) throw new ServiceUnavailableException();
      throw err;
    }

    const rows = await this.db.query<StaffRow>(
      'SELECT id, email, display_name, role FROM platform.staff_by_subject($1)',
      [sub],
    );
    const row = rows[0];
    if (!row || !isStaffRole(row.role)) throw new ForbiddenException();
    const staff: StaffPrincipal = {
      staffId: row.id,
      sub,
      email: row.email,
      displayName: row.display_name,
      role: row.role,
      permissions: permissionsOf(row.role),
    };
    const required = this.reflector.getAllAndOverride<StaffPermission | typeof ANY | undefined>(REQUIRED, targets);
    // Эрхээ заагаагүй endpoint хаалттай: мартвал бүх ажилтанд нээгдэхгүй.
    if (!required || (required !== ANY && !staff.permissions.includes(required))) throw new ForbiddenException();
    req.staff = staff;
    return true;
  }
}

function unauthorized(ctx: ExecutionContext, error?: 'invalid_token'): UnauthorizedException {
  const value = error ? `Bearer realm="nomada-staff", error="${error}"` : 'Bearer realm="nomada-staff"';
  ctx.switchToHttp().getResponse<{ header(name: string, value: string): unknown }>().header('WWW-Authenticate', value);
  return new UnauthorizedException();
}
