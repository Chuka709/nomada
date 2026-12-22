import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { ReportTemplatesController } from './report-templates.controller';
import { ReportsController } from './reports.controller';

@Module({ imports: [StorageModule], controllers: [ReportsController, ReportTemplatesController] })
export class ReportsModule {}
