import { Module } from '@nestjs/common';
import { ClickHouseClient } from './clickhouse-client';

@Module({ providers: [ClickHouseClient], exports: [ClickHouseClient] })
export class ClickHouseModule {}
