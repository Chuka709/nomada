import { Logger } from '@nestjs/common';
import { startDispatcher } from './dispatch/dispatcher';
import { loadDispatchEnv } from './dispatch/dispatch-env';

// Ирэх цаг тооцогч (ADR-0021 §5): API-ийн код, тусдаа процесс.
const logger = new Logger('Dispatch');

async function main(): Promise<void> {
  const dispatcher = await startDispatcher(loadDispatchEnv(), (level, text) => {
    if (level === 'warn') logger.warn(text);
    else logger.log(text);
  });
  let closing = false;
  const close = (): void => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(1), 15_000).unref();
    void dispatcher.close().then(() => process.exit(0));
  };
  process.on('SIGTERM', close);
  process.on('SIGINT', close);
}

main().catch((err: unknown) => {
  logger.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
