import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { ReportSchedulesController } from './report-schedules.controller';
import { ReportTemplatesController } from './report-templates.controller';
import { ReportsController } from './reports.controller';

@Module({ imports: [StorageModule], controllers: [ReportsController, ReportTemplatesController, ReportSchedulesController] })
export class ReportsModule {}
