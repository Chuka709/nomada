import { Module } from '@nestjs/common';
import { GroupsController } from './groups.controller';
import { UnitFieldsController } from './unit-fields.controller';
import { UnitArchiveController } from './unit-archive.controller';
import { UnitsController } from './units.controller';

@Module({ controllers: [UnitArchiveController, UnitsController, UnitFieldsController, GroupsController] })
export class UnitsModule {}
