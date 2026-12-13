import { Global, Module } from '@nestjs/common';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { DatabaseService, DB_POOL, DB_TENANT_OPTIONS } from './database.service';
import { createPool } from './pool';
import type { WithTenantOptions } from './with-tenant';

@Global()
@Module({
  providers: [
    {
      provide: DB_POOL,
      inject: [ENV],
      useFactory: (env: Env) =>
        createPool({
          connectionString: env.DATABASE_URL,
          max: env.DB_POOL_MAX,
          connectTimeoutMs: env.DB_CONNECT_TIMEOUT_MS,
          applicationName: 'nomada-api',
        }),
    },
    {
      provide: DB_TENANT_OPTIONS,
      inject: [ENV],
      useFactory: (env: Env): WithTenantOptions => ({
        appRole: env.DB_APP_ROLE,
        statementTimeoutMs: env.DB_STATEMENT_TIMEOUT_MS,
        lockTimeoutMs: env.DB_LOCK_TIMEOUT_MS,
        idleInTxTimeoutMs: env.DB_IDLE_IN_TX_TIMEOUT_MS,
      }),
    },
    DatabaseService,
  ],
  exports: [DatabaseService],
})
export class DbModule {}
