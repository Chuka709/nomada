import {
  Controller,
  Get,
  Global,
  Header,
  Inject,
  Module,
  ServiceUnavailableException,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ProblemFilter } from '../common/problem.filter';
import { Public } from '../auth/principal';
import { TokenVerifier } from '../auth/token-verifier';
import { ADMIN_ENV, type AdminEnv } from './admin-env';
import { AdminAuthGuard, AnyStaff, CurrentStaff, STAFF_TOKEN_VERIFIER, type StaffPrincipal } from './admin-auth.guard';
import { ADMIN_DB_OPTIONS, PlatformDbService, type AdminDbOptions } from '../db/platform-db.service';
import { ADMIN_CLICKHOUSE, AdminClickHouseClient } from './admin-clickhouse';
import { UserIdp } from '../idp/user-idp';
import { AdminAnnouncementsController } from './announcements.controller';
import { AdminBillingController } from './billing.controller';
import { AdminDevicesController } from './devices.controller';
import { AdminFlagsController } from './flags.controller';
import { InstallationsController } from './installations.controller';
import { AdminInvoicesController } from './invoices.controller';
import { SupportTicketsController } from './support-tickets.controller';
import { AdminSupportViewController } from './support-view.controller';
import { TenantsController } from './tenants.controller';
import { UndecodedController, UndecodedService } from './undecoded.controller';
import { AdminUsageController } from './usage.controller';
import { UnknownDevicesController, UnknownDevicesService } from './unknown-devices.controller';

/** Админ API-ийн `Me`: вэбийн админ хэсэг цэсээ эрхээр харуулна (эрхийн шалгалт нь энд). */
export interface StaffMeResponse {
  staff_id: string;
  email: string;
  display_name: string;
  role: StaffPrincipal['role'];
  permissions: StaffPrincipal['permissions'];
}

@Controller('admin/v1/me')
export class AdminMeController {
  @AnyStaff()
  @Get()
  @Header('Cache-Control', 'no-store')
  me(@CurrentStaff() s: StaffPrincipal): StaffMeResponse {
    return { staff_id: s.staffId, email: s.email, display_name: s.displayName, role: s.role, permissions: s.permissions };
  }
}

// Нэвтрэлтгүй probe: зөвхөн сангийн холболт.
@Public()
@Controller('admin/healthz')
export class AdminHealthController {
  constructor(@Inject(PlatformDbService) private readonly db: PlatformDbService) {}

  @Get()
  async check(): Promise<{ status: 'ok' }> {
    try {
      await this.db.ping();
    } catch {
      throw new ServiceUnavailableException({ status: 'unavailable' });
    }
    return { status: 'ok' };
  }
}

/**
 * Платформын админ API (ADR-0016): харилцагчийн AppModule-ийг огт импортлохгүй — өөр сангийн login, өөр realm,
 * өөр guard. ADMIN_ENV-ийг дуудагч (admin-main.ts эсвэл тест) өгнө.
 */
@Global()
@Module({
  providers: [
    {
      provide: ADMIN_DB_OPTIONS,
      inject: [ADMIN_ENV],
      useFactory: (env: AdminEnv): AdminDbOptions => ({
        connectionString: env.ADMIN_DATABASE_URL,
        platformRole: env.ADMIN_DB_ROLE,
        max: env.ADMIN_DB_POOL_MAX,
        connectTimeoutMs: env.ADMIN_DB_CONNECT_TIMEOUT_MS,
        statementTimeoutMs: env.ADMIN_DB_STATEMENT_TIMEOUT_MS,
      }),
    },
    PlatformDbService,
    {
      provide: ADMIN_CLICKHOUSE,
      inject: [ADMIN_ENV],
      useFactory: (env: AdminEnv) =>
        new AdminClickHouseClient({
          url: env.ADMIN_CLICKHOUSE_URL,
          database: env.ADMIN_CLICKHOUSE_DATABASE,
          user: env.ADMIN_CLICKHOUSE_USER,
          password: env.ADMIN_CLICKHOUSE_PASSWORD,
          timeoutMs: env.ADMIN_CLICKHOUSE_TIMEOUT_MS,
        }),
    },
    {
      provide: UserIdp,
      inject: [ADMIN_ENV],
      useFactory: (env: AdminEnv) =>
        new UserIdp({
          issuer: env.ADMIN_USER_OIDC_ISSUER,
          clientId: env.ADMIN_USER_IDP_CLIENT_ID,
          clientSecret: env.ADMIN_USER_IDP_CLIENT_SECRET,
          timeoutMs: env.ADMIN_USER_IDP_TIMEOUT_MS,
          webUrl: env.WEB_URL,
          webClientId: env.ADMIN_WEB_CLIENT_ID,
        }),
    },
    UnknownDevicesService,
    UndecodedService,
    {
      provide: STAFF_TOKEN_VERIFIER,
      inject: [ADMIN_ENV],
      useFactory: (env: AdminEnv) =>
        new TokenVerifier({
          issuer: env.ADMIN_OIDC_ISSUER,
          audience: env.ADMIN_OIDC_AUDIENCE,
          jwksUrl: env.ADMIN_OIDC_JWKS_URL ?? `${env.ADMIN_OIDC_ISSUER}/protocol/openid-connect/certs`,
          jwksTimeoutMs: env.ADMIN_OIDC_JWKS_TIMEOUT_MS,
          clockToleranceSec: env.ADMIN_OIDC_CLOCK_TOLERANCE_SEC,
        }),
    },
    // Глобал: шинэ админ controller анхдагчаар хаалттай.
    { provide: APP_GUARD, useClass: AdminAuthGuard },
    { provide: APP_FILTER, useClass: ProblemFilter },
  ],
  controllers: [AdminMeController, AdminHealthController, UnknownDevicesController, UndecodedController, TenantsController, AdminBillingController, AdminInvoicesController, InstallationsController, SupportTicketsController, AdminAnnouncementsController, AdminUsageController, AdminDevicesController, AdminFlagsController, AdminSupportViewController],
  exports: [PlatformDbService],
})
export class AdminModule {}
