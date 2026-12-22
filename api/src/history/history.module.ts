import { Module } from '@nestjs/common';
import { ClickHouseModule } from '../clickhouse/clickhouse.module';
import { MessagesController } from './messages.controller';
import { TrackController } from './track.controller';

@Module({ imports: [ClickHouseModule], controllers: [TrackController, MessagesController] })
export class HistoryModule {}
