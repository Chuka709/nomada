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
}

/** Guard-ийн бөглөх хүсэлтийн хэсэг (Fastify-ийн төрлийг шууд импортлохгүй). */
export interface AuthRequest {
  headers: Record<string, string | string[] | undefined>;
  principal?: Principal;
}

export const IS_PUBLIC = 'nomada:isPublic';
/** Нэвтрэлтгүй endpoint (зөвхөн probe гэх мэт). Бусад бүх endpoint анхдагчаар хаалттай. */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC, true);

export const CurrentPrincipal = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => {
  const { principal } = ctx.switchToHttp().getRequest<AuthRequest>();
  // Guard ажиллаагүй (Public endpoint дээр ашигласан) бол программын алдаа.
  if (!principal) throw new Error('CurrentPrincipal: guard principal бөглөөгүй');
  return principal;
});
