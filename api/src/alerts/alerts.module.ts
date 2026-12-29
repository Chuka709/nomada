import { Module } from '@nestjs/common';
import { ClickHouseModule } from '../clickhouse/clickhouse.module';
import { AlertRecomputeController } from './alert-recompute.controller';
import { AlertRulesController } from './alert-rules.controller';
import { AlertsController } from './alerts.controller';
import { RulePreview } from './rule-preview';

@Module({ imports: [ClickHouseModule], controllers: [AlertRulesController, AlertRecomputeController, AlertsController], providers: [RulePreview] })
export class AlertsModule {}
