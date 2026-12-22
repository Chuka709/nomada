import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { ReportsController } from './reports.controller';

@Module({ imports: [StorageModule], controllers: [ReportsController] })
export class ReportsModule {}
