import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module';
import { ConfigModule } from './config/config.module';
import { DbModule } from './db/db.module';
import { HealthController } from './health/health.controller';
import { RealtimeModule } from './realtime/realtime.module';
import { DevicesModule } from './devices/devices.module';
import { RawModule } from './raw/raw.module';
import { StateModule } from './state/state.module';
import { UnitsModule } from './units/units.module';

@Module({
  imports: [ConfigModule, DbModule, AuthModule, StateModule, RealtimeModule, RawModule, DevicesModule, UnitsModule],
  controllers: [HealthController],
})
export class AppModule {}
