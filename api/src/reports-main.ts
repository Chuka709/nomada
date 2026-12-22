import { Logger } from '@nestjs/common';
import { startReporter } from './reports/reporter';
import { loadReportsEnv } from './reports/reports-env';

// Тайлан гаргагч (ADR-0020 §3): API-ийн код, тусдаа процесс. Хүнд тайлан API-ийн хариуг удаашруулахгүй.
const logger = new Logger('Reports');

async function main(): Promise<void> {
  const reporter = await startReporter(loadReportsEnv(), (level, text) => {
    if (level === 'warn') logger.warn(text);
    else logger.log(text);
  });
  let closing = false;
  const close = (): void => {
    if (closing) return;
    closing = true;
    // Явж буй тайланг дуусгахыг хүлээнэ; амжихгүй бол түрээс (2 мин) дуусаад дахин авагдана.
    setTimeout(() => process.exit(1), 30_000).unref();
    void reporter.close().then(() => process.exit(0));
  };
  process.on('SIGTERM', close);
  process.on('SIGINT', close);
}

main().catch((err: unknown) => {
  logger.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
