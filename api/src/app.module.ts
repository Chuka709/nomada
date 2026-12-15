import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module';
import { ConfigModule } from './config/config.module';
import { DbModule } from './db/db.module';
import { HealthController } from './health/health.controller';
import { StateModule } from './state/state.module';

@Module({
  imports: [ConfigModule, DbModule, AuthModule, StateModule],
  controllers: [HealthController],
})
export class AppModule {}
