import { Logger } from '@nestjs/common';
import { startNotifier } from './notify/notifier';
import { loadNotifyEnv } from './notify/notify-env';

// Анхааруулга хүргэгч (ADR-0019 §7): API-ийн код, тусдаа процесс. Гадаад үйлчилгээ гацсан ч API-д нөлөөлөхгүй.
const logger = new Logger('Notify');

async function main(): Promise<void> {
  const notifier = await startNotifier(loadNotifyEnv(), (level, text) => {
    if (level === 'warn') logger.warn(text);
    else logger.log(text);
  });
  let closing = false;
  const close = (): void => {
    if (closing) return;
    closing = true;
    // Явж буй илгээлтийг дуусгана; гацвал түрээс (2 мин) дуусаад дахин авагдана.
    const timer = setTimeout(() => process.exit(1), 30_000);
    timer.unref();
    void notifier.close().then(() => process.exit(0));
  };
  process.on('SIGTERM', close);
  process.on('SIGINT', close);
}

main().catch((err: unknown) => {
  logger.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
