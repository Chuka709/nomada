import { Module } from '@nestjs/common';
import { ActivationController } from './activation.controller';
import { AppAccessController } from './app-access.controller';
import { DriverIdp } from './driver-idp';
import { MyController } from './my.controller';

@Module({
  controllers: [AppAccessController, ActivationController, MyController],
  providers: [DriverIdp],
  exports: [DriverIdp],
})
export class DriverAppModule {}
