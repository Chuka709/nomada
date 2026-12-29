import { Logger } from '@nestjs/common';
import { startPurger } from './purge/purger';
import { loadPurgeEnv } from './purge/purge-env';

// Гэрээ дууссан байгууллагыг устгагч (M09): тусдаа процесс. Устгах эрх API, тайлангийн процесст байхгүй.
const logger = new Logger('Purge');

async function main(): Promise<void> {
  const purger = await startPurger(loadPurgeEnv(), (level, text) => {
    if (level === 'warn') logger.warn(text);
    else logger.log(text);
  });
  let closing = false;
  const close = (): void => {
    if (closing) return;
    closing = true;
    // Явж буй алхмыг дуусгахыг хүлээнэ; амжихгүй бол түрээс (2 мин) дуусаад үргэлжилнэ.
    setTimeout(() => process.exit(1), 30_000).unref();
    void purger.close().then(() => process.exit(0));
  };
  process.on('SIGTERM', close);
  process.on('SIGINT', close);
}

main().catch((err: unknown) => {
  logger.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
