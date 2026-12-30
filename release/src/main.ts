// Хэрэглээ: node src/main.ts watch | status | start|promote|rollback|finish "<шалтгаан>" [--now]
import { finish, promote, Refused, rollback, start, type Targets } from './commands.ts';
import { Stages } from './stage.ts';
import { Watcher } from './watch.ts';

const TICK_MS = 5_000;
const env = process.env;
const stages = new Stages(env['RELEASE_DATA'] ?? new URL('../data', import.meta.url).pathname);
const targets: Targets = {
  canaryWeb: env['CANARY_WEB_URL'] ?? 'http://127.0.0.1:3011',
  canaryApi: env['CANARY_API_URL'] ?? 'http://127.0.0.1:3120',
};
const [command, ...rest] = process.argv.slice(2);
const now = rest.includes('--now');
const reason = rest.filter((a) => a !== '--now').join(' ').trim();

const say = (text: string): void => {
  console.log(`${new Date().toISOString()} ${text}`);
};

function watch(): void {
  const watcher = new Watcher(stages);
  const step = (): void => {
    try {
      const why = watcher.tick();
      if (why) console.error(`${new Date().toISOString()} АВТОМАТ БУЦААЛТ: ${why}`);
    } catch (err) {
      // Диск дүүрсэн г.м.: тэмдэг шинэчлэгдэхгүй тул start, promote өөрөө хаагдана.
      console.error('Хянагчийн алхам бүтсэнгүй:', err);
    }
  };
  say(`Хянаж байна: ${stages.dir}, үе шат ${stages.current()}`);
  step();
  setInterval(step, TICK_MS);
}

function status(): void {
  const { canary, stable } = new Watcher(stages).summary();
  const line = (s: typeof canary): string =>
    `${s.total} хүсэлт, ${s.errors} алдаа, p95 ${s.p95 === null ? '-' : `${s.p95.toFixed(2)} с`}`;
  console.log(`Үе шат: ${stages.current()}   Хянагч: ${stages.watched() ? 'ажиллаж байна' : 'ЗОГССОН'}`);
  console.log(`Сүүлийн 5 минут\n  шинэ:    ${line(canary)}\n  одоогийн: ${line(stable)}`);
  console.log(['Түүх:', ...stages.history().slice(-10)].join('\n  '));
}

async function run(): Promise<void> {
  if (command === 'watch') { watch(); return; }
  if (command === 'status') { status(); return; }
  if (command !== 'start' && command !== 'promote' && command !== 'rollback' && command !== 'finish') {
    throw new Refused('Хэрэглээ: watch | status | start | promote [--now] | rollback | finish "<шалтгаан>"');
  }
  if (reason.length < 3) throw new Refused('Шалтгаанаа бичнэ үү, жишээ: start "v1.4 тайлангийн засвар"');
  if (command === 'start') await start(stages, targets, reason);
  else if (command === 'promote') await promote(stages, targets, reason, now);
  else if (command === 'rollback') rollback(stages, reason);
  else finish(stages, reason);
  say(`Үе шат: ${stages.current()}`);
}

run().catch((err: unknown) => {
  if (!(err instanceof Refused)) throw err;
  console.error(err.message);
  process.exitCode = 1;
});
