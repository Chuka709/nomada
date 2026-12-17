import { Module } from '@nestjs/common';
import { ClickHouseModule } from '../clickhouse/clickhouse.module';
import { TrackController } from './track.controller';

@Module({ imports: [ClickHouseModule], controllers: [TrackController] })
export class HistoryModule {}
