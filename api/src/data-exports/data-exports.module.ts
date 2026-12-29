import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { DataExportLinksController } from './data-export-links.controller';
import { DataExportsController } from './data-exports.controller';

@Module({ imports: [StorageModule], controllers: [DataExportsController, DataExportLinksController] })
export class DataExportsModule {}
