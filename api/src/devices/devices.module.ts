import { Module } from '@nestjs/common';
import { DevicesImportController } from './devices-import.controller';
import { DevicesController } from './devices.controller';

@Module({ controllers: [DevicesController, DevicesImportController] })
export class DevicesModule {}
