import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module';
import { StorageModule } from '../storage/storage.module';
import { ActivationController } from './activation.controller';
import { AppAccessController } from './app-access.controller';
import { DriverIdp } from './driver-idp';
import { MyController } from './my.controller';
import { MyPushController } from './my-push.controller';
import { MyWorkController } from './my-work.controller';

@Module({
  imports: [OrdersModule, StorageModule],
  controllers: [AppAccessController, ActivationController, MyController, MyPushController, MyWorkController],
  providers: [DriverIdp],
  exports: [DriverIdp],
})
export class DriverAppModule {}
