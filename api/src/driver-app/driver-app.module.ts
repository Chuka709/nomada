import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module';
import { StorageModule } from '../storage/storage.module';
import { ActivationController } from './activation.controller';
import { AppAccessController } from './app-access.controller';
import { AppUnitsController } from './app-units.controller';
import { DriverIdp } from './driver-idp';
import { MyController } from './my.controller';
import { MyPushController } from './my-push.controller';
import { MyUnitController } from './my-unit.controller';
import { MyWorkController } from './my-work.controller';

@Module({
  imports: [OrdersModule, StorageModule],
  controllers: [
    AppAccessController, AppUnitsController, ActivationController, MyController, MyPushController, MyUnitController,
    MyWorkController,
  ],
  providers: [DriverIdp],
  exports: [DriverIdp],
})
export class DriverAppModule {}
