import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { GroupsController } from './groups.controller';
import { UnitFieldsController } from './unit-fields.controller';
import { UnitArchiveController } from './unit-archive.controller';
import { UnitCopyController } from './unit-copy.controller';
import { MaintenanceController } from './maintenance.controller';
import { UnitDocumentsController } from './unit-documents.controller';
import { UnitPhotosController } from './unit-photos.controller';
import { UnitTagsController } from './unit-tags.controller';
import { UnitTemplatesController } from './unit-templates.controller';
import { UnitsController } from './units.controller';

@Module({
  imports: [StorageModule],
  controllers: [
    UnitArchiveController,
    UnitCopyController,
    MaintenanceController,
    UnitDocumentsController,
    UnitTagsController,
    UnitTemplatesController,
    UnitPhotosController,
    UnitsController,
    UnitFieldsController,
    GroupsController,
  ],
})
export class UnitsModule {}
