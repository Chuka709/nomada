import { Module } from '@nestjs/common';
import { ClickHouseModule } from '../clickhouse/clickhouse.module';
import { RoutingModule } from '../routing/routing.module';
import { CoverageController } from './coverage.controller';
import { MessagesController } from './messages.controller';
import { TrackController } from './track.controller';
import { TripsController } from './trips.controller';

@Module({ imports: [ClickHouseModule, RoutingModule], controllers: [TrackController, TripsController, MessagesController, CoverageController] })
export class HistoryModule {}
