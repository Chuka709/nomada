import { Module } from '@nestjs/common';
import { ClickHouseModule } from '../clickhouse/clickhouse.module';
import { SensorsController } from './sensors.controller';

@Module({ imports: [ClickHouseModule], controllers: [SensorsController] })
export class SensorsModule {}
