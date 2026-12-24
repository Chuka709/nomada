import { Module } from '@nestjs/common';
import { GroupsController } from './groups.controller';
import { UnitFieldsController } from './unit-fields.controller';
import { UnitArchiveController } from './unit-archive.controller';
import { UnitCopyController } from './unit-copy.controller';
import { UnitsController } from './units.controller';

@Module({ controllers: [UnitArchiveController, UnitCopyController, UnitsController, UnitFieldsController, GroupsController] })
export class UnitsModule {}
