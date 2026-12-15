import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS, type Permission } from '../access/builtin-roles';
import { DatabaseService } from '../db/database.service';
import { type AuthRequest, IS_PUBLIC, type Principal } from './principal';
import { InvalidTokenError, TokenVerifier, TokenVerifierUnavailableError } from './token-verifier';

export const TOKEN_VERIFIER = Symbol('TOKEN_VERIFIER');

// Scheme-ийн нэр том, жижиг үсэг ялгахгүй (RFC 7235); token-ийн тэмдэгт нь хатуу.
const BEARER = /^[Bb][Ee][Aa][Rr][Ee][Rr] ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;
const KNOWN = new Set<string>(PERMISSIONS);

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  unit_access: 'all' | 'groups';
  role_id: string;
  role_name: string;
  builtin: string | null;
  permissions: string[];
}

// Идэвхтэй хэрэглэгч л. RLS + tenant_id шүүлтүүр: token-ий tenant-аас өөр tenant-ийн мөр хэзээ ч олдохгүй.
const USER_SQL = `SELECT u.id, u.email, u.display_name, u.unit_access, r.id AS role_id, r.name AS role_name, r.builtin,
       ARRAY(SELECT rp.permission::text FROM role_permissions rp
              WHERE rp.tenant_id = u.tenant_id AND rp.role_id = u.role_id ORDER BY 1) AS permissions
  FROM users u JOIN roles r ON r.tenant_id = u.tenant_id AND r.id = u.role_id
 WHERE u.tenant_id = $1 AND u.idp_subject = $2 AND u.status = 'active'`;

/**
 * Глобал guard: @Public()-гүй бүх endpoint Bearer token шаардана. 401 — token алга/хүчингүй;
 * 403 — token хүчинтэй ч энэ tenant-д идэвхтэй хэрэглэгч алга; 503 — Keycloak-ийн JWKS хүрэхгүй.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
    @Inject(DatabaseService) private readonly db: DatabaseService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<AuthRequest>();
    const header = req.headers.authorization;
    const token = typeof header === 'string' ? BEARER.exec(header)?.[1] : undefined;
    if (!token) throw unauthorized(ctx);

    let verified;
    try {
      verified = await this.verifier.verify(token);
    } catch (err) {
      if (err instanceof InvalidTokenError) throw unauthorized(ctx, 'invalid_token');
      if (err instanceof TokenVerifierUnavailableError) throw new ServiceUnavailableException();
      throw err;
    }

    const rows = await this.db.withTenant(verified.tenantId, (tx) =>
      tx.query<UserRow>(USER_SQL, [verified.tenantId, verified.sub]),
    );
    const row = rows[0];
    if (!row) throw new ForbiddenException();
    req.principal = toPrincipal(verified.tenantId, verified.sub, row);
    return true;
  }
}

/** RFC 6750 §3: 401-д `WWW-Authenticate` — client token-оо шинэчлэх эсэхээ үүгээр мэднэ. */
function unauthorized(ctx: ExecutionContext, error?: 'invalid_token'): UnauthorizedException {
  const value = error ? `Bearer realm="gps", error="${error}"` : 'Bearer realm="gps"';
  ctx.switchToHttp().getResponse<{ header(name: string, value: string): unknown }>().header('WWW-Authenticate', value);
  return new UnauthorizedException();
}

function toPrincipal(tenantId: string, sub: string, row: UserRow): Principal {
  return {
    tenantId,
    userId: row.id,
    sub,
    email: row.email,
    displayName: row.display_name,
    role: { id: row.role_id, name: row.role_name, builtin: row.builtin },
    unitAccess: row.unit_access,
    // Domain нь каталогоос гадуурх утгыг зөвшөөрөхгүй; энд зөвхөн төрлийг нарийсгана.
    permissions: row.permissions.filter((p): p is Permission => KNOWN.has(p)),
  };
}
