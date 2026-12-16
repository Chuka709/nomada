import { Global, Module } from '@nestjs/common';
import { ADMIN_ENV, loadAdminEnv } from './admin-env';
import { AdminModule } from './admin.module';

@Global()
@Module({
  providers: [{ provide: ADMIN_ENV, useFactory: () => loadAdminEnv() }],
  exports: [ADMIN_ENV],
})
export class AdminConfigModule {}

/** Админ API-ийн үндсэн модуль (admin-main.ts). Харилцагчийн AppModule-ээс бүрэн тусдаа (ADR-0016). */
@Module({ imports: [AdminConfigModule, AdminModule] })
export class AdminAppModule {}
