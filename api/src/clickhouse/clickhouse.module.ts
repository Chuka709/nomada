import { Module } from '@nestjs/common';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { CLICKHOUSE_OPTIONS, ClickHouseClient, type ClickHouseOptions } from './clickhouse-client';

@Module({
  providers: [
    {
      provide: CLICKHOUSE_OPTIONS,
      inject: [ENV],
      useFactory: (env: Env): ClickHouseOptions => ({
        url: env.CLICKHOUSE_URL,
        database: env.CLICKHOUSE_DATABASE,
        user: env.CLICKHOUSE_USER,
        password: env.CLICKHOUSE_PASSWORD,
        timeoutMs: env.CLICKHOUSE_TIMEOUT_MS,
      }),
    },
    ClickHouseClient,
  ],
  exports: [ClickHouseClient],
})
export class ClickHouseModule {}
