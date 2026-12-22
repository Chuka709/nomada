import { Module } from '@nestjs/common';
import { ClickHouseModule } from '../clickhouse/clickhouse.module';
import { AlertRulesController } from './alert-rules.controller';
import { RulePreview } from './rule-preview';

@Module({ imports: [ClickHouseModule], controllers: [AlertRulesController], providers: [RulePreview] })
export class AlertsModule {}
