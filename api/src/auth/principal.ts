import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Permission } from '../access/builtin-roles';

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
  /** tenants.status (docs/07): active биш бол guard ихэнх endpoint-ийг хаана (`AllowInactiveTenant`). */
  tenantStatus: TenantStatus;
  /** API түлхүүрээр нэвтэрсэн: `userId` нь түлхүүрийн id. Хүний хүсэлтэд байхгүй. */
  apiKey?: { id: string; name: string };
}

/** `users` руу заасан баганад бичих id: API түлхүүрээр хийсэн үйлдэлд `null`. */
export const actorOf = (p: Principal): string | null => (p.apiKey ? null : p.userId);

export const TENANT_STATUSES = ['active', 'soft_blocked', 'suspended'] as const;
export type TenantStatus = (typeof TENANT_STATUSES)[number];

/** Guard-ийн бөглөх хүсэлтийн хэсэг (Fastify-ийн төрлийг шууд импортлохгүй). */
export interface AuthRequest {
  headers: Record<string, string | string[] | undefined>;
  ip: string;
  principal?: Principal;
}

export const IS_PUBLIC = 'nomada:isPublic';
/** Нэвтрэлтгүй endpoint (зөвхөн probe гэх мэт). Бусад бүх endpoint анхдагчаар хаалттай. */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC, true);

export const ALLOW_INACTIVE_TENANT = 'nomada:allowInactiveTenant';
/**
 * Tenant блоклогдсон (soft_blocked/suspended) үед ч ажиллах endpoint — вэб төлбөрийн/мэдэгдлийн хуудсаа
 * харуулахад хэрэгтэй (`/v1/me`). Өгөгдөл буцаадаг endpoint-д хэрэглэхгүй.
 */
export const AllowInactiveTenant = (): MethodDecorator & ClassDecorator => SetMetadata(ALLOW_INACTIVE_TENANT, true);

export const CurrentPrincipal = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => {
  const { principal } = ctx.switchToHttp().getRequest<AuthRequest>();
  // Guard ажиллаагүй (Public endpoint дээр ашигласан) бол программын алдаа.
  if (!principal) throw new Error('CurrentPrincipal: guard principal бөглөөгүй');
  return principal;
});
