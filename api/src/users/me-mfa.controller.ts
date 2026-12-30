import { Controller, Get, Header, Inject } from '@nestjs/common';
import { AllowInactiveTenant, CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { UserIdp } from '../idp/user-idp';
import { needsMfa } from './access';

// OpenAPI `getMyMfa` (M09, ADR-0038). Асаалттай эсэх нь зөвхөн Keycloak-д.

const EVERYONE_SQL = 'SELECT mfa_everyone AS everyone FROM tenants WHERE id = $1';

@AllowInactiveTenant()
@Controller('v1/me/mfa')
export class MeMfaController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(UserIdp) private readonly idp: UserIdp,
  ) {}

  /** `enabled`: нэвтрэлтийн үйлчилгээ хариу өгөхгүй бол `null`. */
  @Get()
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal): Promise<{ enabled: boolean | null; required: boolean }> {
    const [t] = await this.db.withTenant(p.tenantId, (tx) => tx.query<{ everyone: boolean }>(EVERYONE_SQL, [p.tenantId]));
    return { enabled: await this.idp.mfa(p.sub).catch(() => null), required: needsMfa(p.permissions) || t?.everyone === true };
  }
}
