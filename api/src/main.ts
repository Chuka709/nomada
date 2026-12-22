import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';
import { createHttpAdapter } from './common/http-adapter';
import { ENV } from './config/config.module';
import type { Env } from './config/env';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, createHttpAdapter());
  app.enableShutdownHooks();
  const env = app.get<Env>(ENV);
  await app.listen(env.PORT, env.HOST);
}

bootstrap().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
