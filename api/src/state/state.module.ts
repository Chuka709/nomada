import { Logger, Module } from '@nestjs/common';
import Redis from 'iovalkey';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { StateStore, VALKEY } from './state-store';
import { StatesController } from './states.controller';

@Module({
  providers: [
    {
      provide: VALKEY,
      inject: [ENV],
      useFactory: (env: Env) => {
        // Эхлэхэд холбогдоно (апп-ыг зогсоохгүй): Valkey унтарсан бол retryStrategy дахин оролдож, тэр
        // хооронд хүсэлтүүд 503 авна.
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
          log.warn(`холболт тасарлаа, /v1/states 503 буцаана: ${err.message}`);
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
  ],
  controllers: [StatesController],
})
export class StateModule {}
