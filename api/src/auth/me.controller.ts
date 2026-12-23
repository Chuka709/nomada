import { Controller, Get, Header } from '@nestjs/common';
import type { Permission } from '../access/builtin-roles';
import type { Module } from '../access/modules';
import { AllowInactiveTenant, CurrentPrincipal, type Principal, type TenantStatus } from './principal';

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
  tenant_status: TenantStatus;
}

// Нэвтэрсэн хэрэглэгч өөрийгөө: вэб нь цэс, товчийг эрхээр харуулахад (эрхийн шалгалт нь API-д).
@Controller('v1/me')
export class MeController {
  @Get()
  @AllowInactiveTenant()
  @Header('Cache-Control', 'no-store')
  me(@CurrentPrincipal() p: Principal): MeResponse {
    return {
      tenant_id: p.tenantId,
      user_id: p.userId,
      email: p.email,
      display_name: p.displayName,
      role: p.role,
      unit_access: p.unitAccess,
      permissions: p.permissions,
      modules: p.modules,
      tenant_status: p.tenantStatus,
    };
  }
}
