import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { GroupsController } from './groups.controller';
import { UnitFieldsController } from './unit-fields.controller';
import { UnitArchiveController } from './unit-archive.controller';
import { UnitCopyController } from './unit-copy.controller';
import { UnitDocumentsController } from './unit-documents.controller';
import { UnitPhotosController } from './unit-photos.controller';
import { UnitsController } from './units.controller';

@Module({
  imports: [StorageModule],
  controllers: [
    UnitArchiveController,
    UnitCopyController,
    UnitDocumentsController,
    UnitPhotosController,
    UnitsController,
    UnitFieldsController,
    GroupsController,
  ],
})
export class UnitsModule {}
