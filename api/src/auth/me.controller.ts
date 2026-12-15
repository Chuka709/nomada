import { Controller, Get, Header } from '@nestjs/common';
import { CurrentPrincipal, type Principal } from './principal';

// Нэвтэрсэн хэрэглэгч өөрийгөө: вэб нь цэс, товчийг эрхээр харуулахад (эрхийн шалгалт нь API-д).
@Controller('v1/me')
export class MeController {
  @Get()
  @Header('Cache-Control', 'no-store')
  me(@CurrentPrincipal() p: Principal): Omit<Principal, 'sub'> {
    return {
      tenantId: p.tenantId,
      userId: p.userId,
      email: p.email,
      displayName: p.displayName,
      role: p.role,
      unitAccess: p.unitAccess,
      permissions: p.permissions,
    };
  }
}
