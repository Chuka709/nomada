import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Permission } from '../access/builtin-roles';
import type { Flag } from '../access/flags';
import type { Module } from '../access/modules';

/** Нэвтэрсэн хэрэглэгч: token-ийн `sub` + `tenant_id`-аар санаас уншсан. Үүрэг, эрх нь сангаас. */
export interface Principal {
  tenantId: string;
  userId: string;
  sub: string;
  email: string;
  displayName: string;
  role: { id: string; name: string; builtin: string | null };
  unitAccess: 'all' | 'groups';
  permissions: Permission[];
  /** Байгууллагад асаалттай модуль. Эрхээс тусдаа: үүрэг засахад унтарсан модулийн эрх алдагдахгүй. */
  modules: Module[];
  /** Асаалттай туршилтын функц (ADR-0029): байгууллагад эсвэл бүгдэд. */
  flags: Flag[];
  /** tenants.status (docs/07): active биш бол guard ихэнх endpoint-ийг хаана (`AllowInactiveTenant`). */
  tenantStatus: TenantStatus;
  /** API түлхүүрээр нэвтэрсэн: `userId` нь түлхүүрийн id. Хүний хүсэлтэд байхгүй. */
  apiKey?: { id: string; name: string; scopes: readonly string[] };
  /** Дэмжлэгийн ажилтан энэ хэрэглэгчээр харж байна (ADR-0030): зөвхөн `@SupportView()` endpoint. */
  supportView?: { id: string; staffName: string; expiresAt: Date };
  /** Энэ хүсэлтийн Keycloak session. */
  sessionId?: string;
  /** Жолоочийн аппаар нэвтэрсэн (ADR-0022): `drivers.id`. Ажилтанд байхгүй. */
  driverId?: string;
}

/** `users` руу заасан баганад бичих id: API түлхүүрээр хийсэн үйлдэлд `null`. */
export const actorOf = (p: Principal): string | null => (p.apiKey ? null : p.userId);

export const TENANT_STATUSES = ['active', 'soft_blocked', 'suspended'] as const;
export type TenantStatus = (typeof TENANT_STATUSES)[number];

/** Guard-ийн бөглөх хүсэлтийн хэсэг (Fastify-ийн төрлийг шууд импортлохгүй). */
export interface AuthRequest {
  headers: Record<string, string | string[] | undefined>;
  ip: string;
  query?: unknown;
  principal?: Principal;
  installer?: Installer;
}

/** Нэвтэрсэн суурилуулагч (ADR-0023): аль ч байгууллагад уягдаагүй. Харах ажлыг `app.installer_jobs` шийднэ. */
export interface Installer {
  id: string;
  /** Утасны дугаар. */
  login: string;
  consentVersion: string | null;
  consentAt: Date | null;
}

export const IS_PUBLIC = 'nomada:isPublic';
/** Нэвтрэлтгүй endpoint (зөвхөн probe гэх мэт). Бусад бүх endpoint анхдагчаар хаалттай. */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC, true);

export const ALLOW_INACTIVE_TENANT = 'nomada:allowInactiveTenant';
/**
 * Tenant блоклогдсон (soft_blocked/suspended) үед ч ажиллах endpoint — вэб төлбөрийн/мэдэгдлийн хуудсаа
 * харуулахад хэрэгтэй (`/v1/me`, нэхэмжлэл). Бусад өгөгдөл буцаадаг endpoint-д хэрэглэхгүй.
 */
export const AllowInactiveTenant = (): MethodDecorator & ClassDecorator => SetMetadata(ALLOW_INACTIVE_TENANT, true);

export const CurrentPrincipal = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => {
  const { principal } = ctx.switchToHttp().getRequest<AuthRequest>();
  // Guard ажиллаагүй (Public endpoint дээр ашигласан) бол программын алдаа.
  if (!principal) throw new Error('CurrentPrincipal: guard principal бөглөөгүй');
  return principal;
});

export const SUPPORT_VIEW = 'nomada:supportView';
/**
 * Дэмжлэгийн харах горимд нээлттэй endpoint (ADR-0030). Тэмдэглээгүй бүхэн хаалттай. Зөвхөн юу ч өөрчилдөггүй уншилтад; файл, зураг, чат,
 * нууц үг ба түлхүүр, IP хаяг буцаадаг endpoint-д бүү тавь.
 */
export const SupportView = (): MethodDecorator => SetMetadata(SUPPORT_VIEW, true);

export const FOR_DRIVER = 'nomada:forDriver';
/**
 * Жолоочийн аппын endpoint (`/v1/my/*`): зөвхөн жолоочийн realm-ийн token. Тэмдэглээгүй бүх endpoint жолоочид, тэмдэглэсэн нь
 * ажилтанд хаалттай — шинэ endpoint санамсаргүй нээгдэхгүй.
 */
export const ForDriver = (): MethodDecorator & ClassDecorator => SetMetadata(FOR_DRIVER, true);

/** `@ForDriver()` endpoint-д жолоочийн id. */
export function driverOf(p: Principal): string {
  if (!p.driverId) throw new Error('driverOf: @ForDriver() тэмдэглээгүй endpoint');
  return p.driverId;
}

export const FOR_INSTALLER = 'nomada:forInstaller';
/** Суурилуулагчийн endpoint (`/v1/install/*`): зөвхөн тэр realm-ийн token. Бусад бүх endpoint суурилуулагчид хаалттай. */
export const ForInstaller = (): MethodDecorator & ClassDecorator => SetMetadata(FOR_INSTALLER, true);

export const CurrentInstaller = createParamDecorator((_: unknown, ctx: ExecutionContext): Installer => {
  const { installer } = ctx.switchToHttp().getRequest<AuthRequest>();
  if (!installer) throw new Error('CurrentInstaller: @ForInstaller() тэмдэглээгүй endpoint');
  return installer;
});
