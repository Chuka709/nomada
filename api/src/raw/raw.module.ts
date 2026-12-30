import { Module } from '@nestjs/common';
import { ClickHouseModule } from '../clickhouse/clickhouse.module';
import { ConnectionsController } from './connections.controller';
import { RawPacketsController } from './raw-packets.controller';

@Module({ imports: [ClickHouseModule], controllers: [RawPacketsController, ConnectionsController] })
export class RawModule {}
