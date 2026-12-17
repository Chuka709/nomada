import { Module } from '@nestjs/common';
import { GroupsController } from './groups.controller';
import { UnitFieldsController } from './unit-fields.controller';
import { UnitsController } from './units.controller';

@Module({ controllers: [UnitsController, UnitFieldsController, GroupsController] })
export class UnitsModule {}
