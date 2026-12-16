import { Logger, Module } from '@nestjs/common';
import Redis from 'iovalkey';
import { ClickHouseModule } from '../clickhouse/clickhouse.module';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { ClickHouseStates } from './clickhouse-states';
import { StateStore, VALKEY } from './state-store';
import { StatesController } from './states.controller';

@Module({
  imports: [ClickHouseModule],
  providers: [
    {
      provide: VALKEY,
      inject: [ENV],
      useFactory: (env: Env) => {
        // Эхлэхэд холбогдоно (апп-ыг зогсоохгүй): Valkey унтарсан бол retryStrategy дахин оролдож, тэр
        // хооронд /v1/states ClickHouse-оос уншина (хоёулаа унтарсан бол 503).
        const client = new Redis(env.VALKEY_URL, {
          connectTimeout: env.VALKEY_CONNECT_TIMEOUT_MS,
          commandTimeout: env.VALKEY_COMMAND_TIMEOUT_MS,
          // Холболтгүй үед команд дараалалд хүлээхгүй — шууд алдаа (503).
          enableOfflineQueue: false,
          maxRetriesPerRequest: 0,
          // Дахин холбогдох: 100 мс → 2 сек хүртэл.
          retryStrategy: (times: number) => Math.min(times * 100, 2_000),
        });
        // Төлөв солигдох бүрт нэг л мөр (дахин холбогдох оролдлого бүрт биш). URL-ийг хэвлэхгүй (нууц үг).
        const log = new Logger('Valkey');
        let healthy = true;
        client.on('error', (err: Error) => {
          if (!healthy) return;
          healthy = false;
          log.warn(`холболт тасарлаа, /v1/states ClickHouse-оос уншина: ${err.message}`);
        });
        client.on('ready', () => {
          if (healthy) return;
          healthy = true;
          log.log('холболт сэргэлээ');
        });
        return client;
      },
    },
    StateStore,
    ClickHouseStates,
  ],
  controllers: [StatesController],
})
export class StateModule {}
