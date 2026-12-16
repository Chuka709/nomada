import { Module } from '@nestjs/common';
import { ClickHouseModule } from '../clickhouse/clickhouse.module';
import { RawPacketsController } from './raw-packets.controller';

@Module({ imports: [ClickHouseModule], controllers: [RawPacketsController] })
export class RawModule {}
