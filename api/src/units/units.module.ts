import { Module } from '@nestjs/common';
import { UnitFieldsController } from './unit-fields.controller';
import { UnitsController } from './units.controller';

@Module({ controllers: [UnitsController, UnitFieldsController] })
export class UnitsModule {}
