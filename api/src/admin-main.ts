import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AdminAppModule } from './admin/admin-app.module';
import { ADMIN_ENV, type AdminEnv } from './admin/admin-env';

// Платформын админ API (ADR-0016): тусдаа процесс, тусдаа порт (анхдагч 127.0.0.1:3200). Production-д зөвхөн
// дотоод сүлжээ/VPN-ээр нээгдэнэ; харилцагчийн ingress-ээр хэзээ ч гарахгүй.
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(AdminAppModule, new FastifyAdapter());
  app.enableShutdownHooks();
  const env = app.get<AdminEnv>(ADMIN_ENV);
  await app.listen(env.ADMIN_PORT, env.ADMIN_HOST);
}

bootstrap().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
