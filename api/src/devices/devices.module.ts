import { Module } from '@nestjs/common';
import { CommandsController } from './commands.controller';
import { DeviceModelsController } from './device-models.controller';
import { DevicesImportController } from './devices-import.controller';
import { DevicesController } from './devices.controller';

@Module({ controllers: [DevicesController, DevicesImportController, DeviceModelsController, CommandsController] })
export class DevicesModule {}
