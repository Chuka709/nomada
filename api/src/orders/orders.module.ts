import { Module } from '@nestjs/common';
import { ClickHouseModule } from '../clickhouse/clickhouse.module';
import { StorageModule } from '../storage/storage.module';
import { DriverActionsController } from './driver-actions.controller';
import { OrderFilesController } from './order-files.controller';
import { OrdersController } from './orders.controller';
import { ProofLocator } from './proof-location';

@Module({
  imports: [ClickHouseModule, StorageModule],
  controllers: [OrdersController, OrderFilesController, DriverActionsController],
  providers: [ProofLocator],
  exports: [ProofLocator],
})
export class OrdersModule {}
