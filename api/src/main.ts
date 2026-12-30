import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';
import { createHttpAdapter } from './common/http-adapter';
import { HttpMetrics, startMetrics } from './common/metrics';
import { ENV } from './config/config.module';
import { type Env, loadEnv } from './config/env';
import { DatabaseService } from './db/database.service';

async function bootstrap(): Promise<void> {
  const adapter = createHttpAdapter(loadEnv().TRUSTED_PROXIES);
  const http = new HttpMetrics();
  http.attach(adapter);
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter);
  app.enableShutdownHooks();
  const env = app.get<Env>(ENV);
  if (env.METRICS_PORT > 0) {
    const db = app.get(DatabaseService);
    const metrics = await startMetrics({ http, pool: () => db.poolStats(), port: env.METRICS_PORT, host: env.METRICS_HOST });
    app.getHttpServer().once('close', () => {
      metrics.closeAllConnections();
      metrics.close();
    });
  }
  await app.listen(env.PORT, env.HOST);
}

bootstrap().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
