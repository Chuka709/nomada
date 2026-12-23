import { Module } from '@nestjs/common';
import { DriverAppModule } from '../driver-app/driver-app.module';
import { StorageModule } from '../storage/storage.module';
import { DriverAssignmentsController } from './driver-assignments.controller';
import { DriverFieldsController } from './driver-fields.controller';
import { DriverPhotoController } from './driver-photo.controller';
import { DriversController } from './drivers.controller';

@Module({
  imports: [StorageModule, DriverAppModule],
  controllers: [DriversController, DriverPhotoController, DriverFieldsController, DriverAssignmentsController],
})
export class DriversModule {}
