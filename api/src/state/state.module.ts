import { Module } from '@nestjs/common';
import { ClickHouseModule } from '../clickhouse/clickhouse.module';
import { ValkeyModule } from '../valkey/valkey.module';
import { ClickHouseStates } from './clickhouse-states';
import { StateStore } from './state-store';
import { StatesController } from './states.controller';

@Module({
  imports: [ClickHouseModule, ValkeyModule],
  providers: [
    StateStore,
    ClickHouseStates,
  ],
  controllers: [StatesController],
})
export class StateModule {}
