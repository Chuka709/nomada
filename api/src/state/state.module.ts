import { Module } from '@nestjs/common';
import { ClickHouseModule } from '../clickhouse/clickhouse.module';
import { ValkeyModule } from '../valkey/valkey.module';
import { ClickHouseStates } from './clickhouse-states';
import { LatestSensors } from './latest-sensors';
import { NetworkGapsController } from './network-gaps.controller';
import { PresenceController } from './presence.controller';
import { StateStore } from './state-store';
import { StatesController } from './states.controller';

@Module({
  imports: [ClickHouseModule, ValkeyModule],
  providers: [
    StateStore,
    ClickHouseStates,
    LatestSensors,
  ],
  controllers: [StatesController, PresenceController, NetworkGapsController],
  exports: [StateStore, ClickHouseStates],
})
export class StateModule {}
