import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ProblemFilter } from './common/problem.filter';
import { AddressesModule } from './addresses/addresses.module';
import { AuditModule } from './audit/audit.module';
import { AlertsModule } from './alerts/alerts.module';
import { ApiKeysModule } from './api-keys/api-keys.module';
import { AuthModule } from './auth/auth.module';
import { BillingModule } from './billing/billing.module';
import { ChatModule } from './chat/chat.module';
import { ConfigModule } from './config/config.module';
import { DataExportsModule } from './data-exports/data-exports.module';
import { AnnouncementsModule } from './announcements/announcements.module';
import { SupportModule } from './support/support.module';
import { SupportViewModule } from './support-view/support-view.module';
import { DbModule } from './db/db.module';
import { ClickHouseModule } from './clickhouse/clickhouse.module';
import { HealthController } from './health/health.controller';
import { ServiceStatusController } from './health/service-status.controller';
import { RealtimeModule } from './realtime/realtime.module';
import { DevicesModule } from './devices/devices.module';
import { DriversModule } from './drivers/drivers.module';
import { GeofencesModule } from './geofences/geofences.module';
import { HistoryModule } from './history/history.module';
import { InstallModule } from './install/install.module';
import { NotificationsModule } from './notifications/notifications.module';
import { OnboardingModule } from './onboarding/onboarding.module';
import { OrdersModule } from './orders/orders.module';
import { RoutesModule } from './routes/routes.module';
import { PlacesModule } from './places/places.module';
import { RawModule } from './raw/raw.module';
import { ReportsModule } from './reports/reports.module';
import { ShareModule } from './share/share.module';
import { SensorsModule } from './sensors/sensors.module';
import { StateModule } from './state/state.module';
import { UnitsModule } from './units/units.module';
import { ValkeyModule } from './valkey/valkey.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [ConfigModule, DbModule, AuthModule, StateModule, RealtimeModule, RawModule, DevicesModule, UnitsModule, HistoryModule, SensorsModule, GeofencesModule, PlacesModule, DriversModule, ChatModule, OrdersModule, RoutesModule, ShareModule, AlertsModule, NotificationsModule, ReportsModule, ApiKeysModule, InstallModule, UsersModule, AddressesModule, AuditModule, BillingModule, DataExportsModule, SupportModule, SupportViewModule, AnnouncementsModule, OnboardingModule, ClickHouseModule, ValkeyModule],
  controllers: [HealthController, ServiceStatusController],
  // Бүх алдаа RFC 9457 Problem (OpenAPI гэрээ).
  providers: [{ provide: APP_FILTER, useClass: ProblemFilter }],
})
export class AppModule {}
