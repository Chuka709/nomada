import type { ServerResponse } from 'node:http';
import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS, type Permission } from '../access/builtin-roles';
import { isFlag } from '../access/flags';
import { isModule, type Module, moduleOff, NEEDS_MODULE } from '../access/modules';
import { setActor } from '../common/actor';
import { DatabaseService } from '../db/database.service';
import { API_KEY_SCOPE, type ApiKeyScope, HEAVY_SCOPES, parseApiKey, SCOPE_PERMISSION } from './api-key';
import {
  ALLOW_INACTIVE_TENANT,
  type AuthRequest,
  FOR_DRIVER,
  FOR_INSTALLER,
  type Installer,
  IS_PUBLIC,
  type Principal,
  SUPPORT_VIEW,
  TENANT_STATUSES,
  type TenantStatus,
} from './principal';
import { requireAppVersion } from './app-version';
import { parseInvite } from '../driver-app/invite';
import { KeyUsage } from './key-usage';
import { RateLimiter } from './rate-limiter';
import { InvalidTokenError, TokenVerifier, TokenVerifierUnavailableError } from './token-verifier';

export const TOKEN_VERIFIER = Symbol('TOKEN_VERIFIER');
/** Жолоочийн realm-ийнх; тохируулаагүй бол `null`. */
export const DRIVER_TOKEN_VERIFIER = Symbol('DRIVER_TOKEN_VERIFIER');
/** Суурилуулагчийн realm-ийнх; тохируулаагүй бол `null`. */
export const INSTALLER_TOKEN_VERIFIER = Symbol('INSTALLER_TOKEN_VERIFIER');
/** Байгууллагагүй хүсэлт (`app.installer_*` функц): RLS-ээр аль ч байгууллагын мөр харагдахгүй. */
export const NO_TENANT = '00000000-0000-0000-0000-000000000000';

// Scheme-ийн нэр том, жижиг үсэг ялгахгүй (RFC 7235); token-ийн тэмдэгт нь хатуу.
const BEARER = /^[Bb][Ee][Aa][Rr][Ee][Rr] ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;
const SUPPORT_BEARER = /^Bearer (sup_[A-Za-z0-9_-]{64})$/;
const KNOWN = new Set<string>(PERMISSIONS);

interface UserRow {
  id: string;
  email: string | null;
  driver_id: string | null;
  display_name: string;
  unit_access: 'all' | 'groups';
  role_id: string;
  role_name: string;
  builtin: string | null;
  permissions: string[];
  modules: string[];
  flags: string[];
  tenant_status: string;
  touch: boolean;
  revoked: boolean;
}

const MODULES_SQL = `ARRAY(SELECT m.module::text FROM tenant_modules m WHERE m.tenant_id = t.id
                AND (m.ends_on IS NULL OR m.ends_on > (now() AT TIME ZONE t.timezone)::date) ORDER BY 1) AS modules`;
const FLAGS_SQL = `ARRAY(SELECT f.flag::text FROM tenant_flags f WHERE f.tenant_id = t.id
                UNION SELECT g.key::text FROM app.feature_flags g WHERE g.everyone ORDER BY 1) AS flags`;
// Идэвхтэй хэрэглэгч л. RLS + tenant_id шүүлтүүр: token-ий tenant-аас өөр tenant-ийн мөр хэзээ ч олдохгүй.
// `kind` — token-ийн realm: нэг realm-ийн `sub` нөгөө төрлийн хэрэглэгч болохгүй.
const userSql = (who: 'idp_subject = $2' | 'id = $2::uuid'): string => `SELECT u.id, u.email, d.id::text AS driver_id, u.display_name, u.unit_access, r.id AS role_id, r.name AS role_name, r.builtin,
       ARRAY(SELECT rp.permission::text FROM role_permissions rp
              WHERE rp.tenant_id = u.tenant_id AND rp.role_id = u.role_id ORDER BY 1) AS permissions,
       t.status AS tenant_status, ${MODULES_SQL}, ${FLAGS_SQL},
       u.kind = 'staff' AND (u.last_seen_at IS NULL OR u.last_seen_at < now() - interval '5 minutes') AS touch,
       EXISTS (SELECT 1 FROM user_sessions s WHERE s.tenant_id = u.tenant_id AND s.user_id = u.id AND s.session_id = $4
                 AND s.revoked_at IS NOT NULL) AS revoked
  FROM users u JOIN roles r ON r.tenant_id = u.tenant_id AND r.id = u.role_id
       JOIN tenants t ON t.id = u.tenant_id
       LEFT JOIN drivers d ON d.tenant_id = u.tenant_id AND d.user_id = u.id AND d.status = 'active'
 WHERE u.tenant_id = $1 AND u.${who} AND u.status = 'active' AND u.kind = $3`;
const USER_SQL = userSql('idp_subject = $2');
const VIEWED_USER_SQL = userSql('id = $2::uuid');
const SUPPORT_VIEW_SQL = 'SELECT id::text, user_id::text, staff_name, expires_at FROM app.support_view($1)';

// «Сүүлд орсон» (M09): зэрэг ирсэн хүсэлтүүд нэг мөрийг хүлээхгүй.
const SEEN_SQL = `UPDATE users SET last_seen_at = now()
 WHERE tenant_id = $1 AND id = (SELECT x.id FROM users x WHERE x.tenant_id = $1 AND x.id = $2::uuid FOR NO KEY UPDATE SKIP LOCKED)`;

interface ViewRow {
  id: string;
  user_id: string;
  staff_name: string;
  expires_at: Date;
}
interface KeyRow {
  id: string;
  name: string;
  scopes: string[];
  unit_access: 'all' | 'groups';
  ip_ok: boolean;
  touch: boolean;
  tenant_status: string;
  modules: string[];
  flags: string[];
}
// 90 хоног ашиглаагүй түлхүүр ажиллахгүй (docs/16): мартагдсан түлхүүр нээлттэй үлдэхгүй.
const KEY_SQL = `SELECT k.id::text AS id, k.name, k.scopes, k.unit_access,
       cardinality(k.allowed_ips) = 0 OR $3::inet <<= ANY(k.allowed_ips) AS ip_ok,
       k.last_used_at IS NULL OR k.last_used_at < now() - interval '1 minute'
         OR k.last_used_ip IS DISTINCT FROM $3::inet AS touch,
       t.status AS tenant_status, ${MODULES_SQL}, ${FLAGS_SQL}
  FROM api_keys k JOIN tenants t ON t.id = k.tenant_id
 WHERE k.tenant_id = $1 AND (k.key_hash = $2 OR (k.previous_hash = $2 AND k.previous_expires_at > now()))
   AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now())
   AND greatest(k.renewed_at, k.last_used_at) > now() - interval '90 days'`;
// Зэрэг ирсэн хүсэлтүүд нэг мөрийг хүлээхгүй.
const TOUCH_SQL = `UPDATE api_keys SET last_used_at = now(), last_used_ip = $3::inet
 WHERE tenant_id = $1 AND id = (SELECT k.id FROM api_keys k WHERE k.tenant_id = $1 AND k.id = $2::uuid FOR UPDATE SKIP LOCKED)`;

const INSTALLER_SQL = `SELECT id::text AS id, login, consent_version AS "consentVersion", consent_at AS "consentAt"
  FROM app.installer_by_subject($1)`;

/**
 * Глобал guard: @Public()-гүй бүх endpoint Bearer token (эсвэл @AllowApiKey-тэй бол `X-API-Key`) шаардана. 401 — token алга/хүчингүй;
 * 403 — token хүчинтэй ч энэ tenant-д идэвхтэй хэрэглэгч алга; 503 — Keycloak-ийн JWKS хүрэхгүй.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(KeyUsage) private readonly usage: KeyUsage,
    @Inject(DRIVER_TOKEN_VERIFIER) private readonly driverVerifier: TokenVerifier | null,
    @Inject(INSTALLER_TOKEN_VERIFIER) private readonly installerVerifier: TokenVerifier | null,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    // Нэвтрэлтээс өмнө: хуучин апп холбоос нээх, дахин нэвтрэхдээ ч шинэчлэхээ мэднэ.
    requireAppVersion(ctx.switchToHttp().getRequest<AuthRequest>().headers['x-app-version']);
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<AuthRequest>();
    if (req.headers['x-api-key'] !== undefined) return this.apiKey(ctx, req);
    const header = req.headers.authorization;
    const support = typeof header === 'string' ? SUPPORT_BEARER.exec(header)?.[1] : undefined;
    if (support) return this.supportView(ctx, req, support);
    const token = typeof header === 'string' ? BEARER.exec(header)?.[1] : undefined;
    if (!token) throw unauthorized(ctx);

    // Issuer-ийг эндээс зөвхөн аль түлхүүрээр шалгахыг сонгоход: итгэх эсэхийг сонгосон verifier нь шийднэ.
    if (this.installerVerifier?.issued(token)) return this.installer(ctx, req, token, this.installerVerifier);
    const driver = this.driverVerifier !== null && this.driverVerifier.issued(token);
    const verified = await check(ctx, () => (driver ? this.driverVerifier : this.verifier).verify(token));
    if (this.marked(ctx, FOR_INSTALLER)) throw closed('installer_only', 'Зөвхөн суурилуулагчийн горимд');
    if (driver !== this.marked(ctx, FOR_DRIVER)) {
      throw driver
        ? closed('driver_not_supported', 'Жолоочийн аппаас энэ үйлдлийг хийх боломжгүй')
        : closed('driver_only', 'Зөвхөн жолоочийн аппад');
    }

    const rows = await this.db.withTenant(verified.tenantId, (tx) =>
      tx.query<UserRow>(USER_SQL, [verified.tenantId, verified.sub, driver ? 'driver' : 'staff', verified.sessionId ?? null]),
    );
    const row = rows[0];
    if (!row || (driver && !row.driver_id)) throw new ForbiddenException();
    // Хэрэглэгч энэ төхөөрөмжийг гаргасан: токены үлдсэн хугацааг хүлээхгүй.
    if (row.revoked) throw unauthorized(ctx, 'invalid_token');
    if (row.touch) await this.db.withTenant(verified.tenantId, (tx) => tx.query(SEEN_SQL, [verified.tenantId, row.id]));
    const principal = toPrincipal(verified.tenantId, verified.sub, row, verified.sessionId);
    req.principal = principal;
    // Вэб үүгээр чиглүүлэгчийн cookie тавина (ADR-0041). Дэмжлэгийн харах горимд өгөхгүй: ажилтны хөтөч харилцагчийн цагираг руу шилжихгүй.
    if (!driver) {
      const res = ctx.switchToHttp().getResponse<{ header(name: string, value: string): unknown }>();
      res.header('X-Nomada-Ring', principal.flags.includes('early_release') ? 'early' : 'stable');
    }
    setActor({ kind: 'user', id: principal.userId, name: principal.displayName || principal.email });
    this.needActive(ctx, principal);
    return true;
  }

  /** Дэмжлэгийн ажилтан хэрэглэгчээр харж байна (ADR-0030): эрх, бүлэг, модуль нь хэрэглэгчийнх, зөвхөн тэмдэглэсэн endpoint. */
  private async supportView(ctx: ExecutionContext, req: AuthRequest, token: string): Promise<boolean> {
    const session = parseInvite(token, 'sup');
    if (!session) throw unauthorized(ctx, 'invalid_token');
    const { tenantId } = session;
    const [view] = await this.db.withTenant(tenantId, (tx) => tx.query<ViewRow>(SUPPORT_VIEW_SQL, [session.hash]));
    if (!view) throw unauthorized(ctx, 'invalid_token');
    if (!this.marked(ctx, SUPPORT_VIEW)) {
      throw closed('support_view_readonly', 'Дэмжлэгийн харах горимд энэ үйлдлийг хийх боломжгүй');
    }
    const [row] = await this.db.withTenant(tenantId, (tx) => tx.query<UserRow>(VIEWED_USER_SQL, [tenantId, view.user_id, 'staff', null]));
    // Хэрэглэгчийг хаасан бол горим ч дуусна.
    if (!row) throw unauthorized(ctx, 'invalid_token');
    const principal = {
      ...toPrincipal(tenantId, `support-view:${view.id}`, row),
      supportView: { id: view.id, staffName: view.staff_name, expiresAt: view.expires_at },
    };
    req.principal = principal;
    setActor({ kind: 'support', id: view.id, name: view.staff_name });
    this.needActive(ctx, principal);
    return true;
  }

  private needActive(ctx: ExecutionContext, p: Principal): void {
    if (
      p.tenantStatus !== 'active' &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_INACTIVE_TENANT, [ctx.getHandler(), ctx.getClass()])
    ) {
      throw tenantBlocked(p.tenantStatus);
    }
    this.needModule(ctx, p.modules);
  }

  private needModule(ctx: ExecutionContext, modules: readonly Module[]): void {
    const need = this.reflector.getAllAndOverride<Module | undefined>(NEEDS_MODULE, [ctx.getHandler(), ctx.getClass()]);
    if (need && !modules.includes(need)) throw moduleOff(need);
  }

  private marked(ctx: ExecutionContext, key: string): boolean {
    return this.reflector.getAllAndOverride<boolean | undefined>(key, [ctx.getHandler(), ctx.getClass()]) === true;
  }

  private async installer(ctx: ExecutionContext, req: AuthRequest, token: string, verifier: TokenVerifier): Promise<boolean> {
    const { sub } = await check(ctx, () => verifier.verifyTenantless(token));
    if (!this.marked(ctx, FOR_INSTALLER)) {
      throw closed('installer_not_supported', 'Суурилуулагчийн горимоос энэ үйлдлийг хийх боломжгүй');
    }
    const [row] = await this.db.withTenant(NO_TENANT, (tx) => tx.query<Installer>(INSTALLER_SQL, [sub]));
    if (!row) throw new ForbiddenException();
    req.installer = row;
    setActor({ kind: 'installer', id: row.id });
    return true;
  }

  private async apiKey(ctx: ExecutionContext, req: AuthRequest): Promise<boolean> {
    const raw = req.headers['x-api-key'];
    // Token хамт ирвэл аль эрхээр ажиллах нь тодорхойгүй.
    const parsed = typeof raw === 'string' && req.headers.authorization === undefined ? parseApiKey(raw) : null;
    if (!parsed) throw unauthorized(ctx);
    const { tenantId } = parsed;
    const ip = req.ip.replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');
    const [row] = await this.db.withTenant(tenantId, (tx) => tx.query<KeyRow>(KEY_SQL, [tenantId, parsed.hash, ip]));
    if (!row) throw unauthorized(ctx);
    const res = ctx.switchToHttp().getResponse<{ header(name: string, value: string): unknown; raw: ServerResponse }>();
    this.usage.track(res.raw, tenantId, row.id);
    if (!row.ip_ok) throw closed('api_key_ip', 'Энэ IP хаягаас түлхүүрийг ашиглах эрхгүй');

    const scope = this.reflector.get<ApiKeyScope | undefined>(API_KEY_SCOPE, ctx.getHandler());
    const rate = await this.limiter.hit(tenantId, row.id, scope !== undefined && HEAVY_SCOPES.includes(scope));
    res.header('RateLimit-Limit', String(rate.limit));
    res.header('RateLimit-Remaining', String(rate.remaining));
    res.header('RateLimit-Reset', String(rate.resetS));
    if (!rate.allowed) {
      res.header('Retry-After', String(rate.resetS));
      throw new HttpException('Хэт олон хүсэлт', HttpStatus.TOO_MANY_REQUESTS);
    }
    if (row.touch) await this.db.withTenant(tenantId, (tx) => tx.query(TOUCH_SQL, [tenantId, row.id, ip]));

    // Тэмдэглээгүй endpoint түлхүүрт хаалттай: шинэ endpoint санамсаргүй нээгдэхгүй.
    if (!scope) throw closed('api_key_not_supported', 'Энэ үйлдлийг API түлхүүрээр хийх боломжгүй');
    if (!row.scopes.includes(scope)) throw closed('api_key_scope', `Түлхүүрт ${scope} эрх алга`);
    const status = toStatus(row.tenant_status);
    if (status !== 'active') throw tenantBlocked(status);
    const modules = row.modules.filter(isModule);
    if (!modules.includes('integration')) throw moduleOff('integration');
    this.needModule(ctx, modules);
    req.principal = {
      tenantId,
      userId: row.id,
      sub: `api-key:${row.id}`,
      email: '',
      displayName: row.name,
      role: { id: row.id, name: 'API', builtin: null },
      unitAccess: row.unit_access,
      // Scope нь энэ endpoint-ийг аль хэдийн шийдсэн; controller-ийн эрхийн шалгалт түүнийг давтана.
      permissions: [SCOPE_PERMISSION[scope]],
      modules,
      flags: row.flags.filter(isFlag),
      tenantStatus: status,
      apiKey: { id: row.id, name: row.name, scopes: row.scopes },
    };
    setActor({ kind: 'api_key', id: row.id, name: row.name });
    return true;
  }
}

async function check<T>(ctx: ExecutionContext, verify: () => Promise<T>): Promise<T> {
  try {
    return await verify();
  } catch (err) {
    if (err instanceof InvalidTokenError) throw unauthorized(ctx, 'invalid_token');
    if (err instanceof TokenVerifierUnavailableError) throw new ServiceUnavailableException();
    throw err;
  }
}

const closed = (code: string, message: string): ForbiddenException =>
  new ForbiddenException({ statusCode: 403, error: 'Forbidden', code, message });

/** Сангийн CHECK-ээс гадуурх утга гарвал хамгийн хатуугаар (suspended). */
const toStatus = (raw: string): TenantStatus =>
  (TENANT_STATUSES as readonly string[]).includes(raw) ? (raw as TenantStatus) : 'suspended';

/**
 * Tenant блоклогдсон (docs/07 төлбөрийн урсгал): soft_blocked — 402 (вэб төлбөрийн хуудас; төхөөрөмжийн өгөгдөл
 * gateway-д хүлээн авсаар), suspended — 403. `code`-оор вэб ялгана.
 */
function tenantBlocked(status: TenantStatus): HttpException {
  return status === 'soft_blocked'
    ? new HttpException(
        { statusCode: 402, error: 'Payment Required', code: 'tenant_soft_blocked', message: 'төлбөр хоцорсон' },
        HttpStatus.PAYMENT_REQUIRED,
      )
    : new HttpException(
        { statusCode: 403, error: 'Forbidden', code: 'tenant_suspended', message: 'харилцагчийн эрх түдгэлзсэн' },
        HttpStatus.FORBIDDEN,
      );
}

/** RFC 6750 §3: 401-д `WWW-Authenticate` — client token-оо шинэчлэх эсэхээ үүгээр мэднэ. */
function unauthorized(ctx: ExecutionContext, error?: 'invalid_token'): UnauthorizedException {
  const value = error ? `Bearer realm="gps", error="${error}"` : 'Bearer realm="gps"';
  ctx.switchToHttp().getResponse<{ header(name: string, value: string): unknown }>().header('WWW-Authenticate', value);
  return new UnauthorizedException();
}

function toPrincipal(tenantId: string, sub: string, row: UserRow, sessionId?: string): Principal {
  return {
    tenantId,
    userId: row.id,
    sub,
    email: row.email ?? '',
    displayName: row.display_name,
    role: { id: row.role_id, name: row.role_name, builtin: row.builtin },
    unitAccess: row.unit_access,
    // Domain нь каталогоос гадуурх утгыг зөвшөөрөхгүй; энд зөвхөн төрлийг нарийсгана.
    permissions: row.permissions.filter((p): p is Permission => KNOWN.has(p)),
    modules: row.modules.filter(isModule),
    // Кодоос хассан flag-ийн мөр санд үлдсэн ч хүчингүй.
    flags: row.flags.filter(isFlag),
    tenantStatus: toStatus(row.tenant_status),
    ...(sessionId ? { sessionId } : {}),
    ...(row.driver_id ? { driverId: row.driver_id } : {}),
  };
}
