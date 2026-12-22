import { Module } from '@nestjs/common';
import { ClickHouseModule } from '../clickhouse/clickhouse.module';
import { RoutingModule } from '../routing/routing.module';
import { MessagesController } from './messages.controller';
import { TrackController } from './track.controller';

@Module({ imports: [ClickHouseModule, RoutingModule], controllers: [TrackController, MessagesController] })
export class HistoryModule {}
