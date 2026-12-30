// Хянагч: nginx-ийн логийг уншиж, шинэ хувилбар муу бол үе шатыг хаана.
import { closeSync, existsSync, openSync, readSync, statSync, truncateSync } from 'node:fs';
import { stats, verdict, WINDOW_MS } from './judge.ts';
import { parseLine, type Sample } from './log.ts';
import type { Stages } from './stage.ts';

const MAX_LOG_BYTES = 50 * 1024 * 1024;
const CHUNK = 1024 * 1024;

export class Watcher {
  readonly #stages: Stages;
  #offset = 0;
  /** Мөрийн дундуур уншсан үлдэгдэл. */
  #rest = '';
  #samples: Sample[] = [];

  constructor(stages: Stages) {
    this.#stages = stages;
  }

  /** Нэг алхам; буцаасан бол шалтгаан нь. */
  tick(now = Date.now()): string | null {
    this.#read();
    const since = this.#stages.since();
    const windowStart = now - WINDOW_MS;
    this.#samples = this.#samples.filter((s) => s.at >= windowStart);
    this.#stages.beat();
    if (since === null) return null;
    // Өмнөх оролдлогын алдаа шинэ оролдлогыг буцаахгүй.
    const from = Math.max(since, windowStart);
    const reason = verdict(stats(this.#samples, 'canary', from), stats(this.#samples, 'stable', windowStart));
    if (reason) this.#stages.set('off', `АВТОМАТ БУЦААЛТ: ${reason}`, new Date(now));
    return reason;
  }

  #read(): void {
    const file = this.#stages.logFile;
    if (!existsSync(file)) return;
    const size = statSync(file).size;
    if (size < this.#offset) {
      this.#offset = 0;
      this.#rest = '';
    }
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(CHUNK);
      for (let n = readSync(fd, buf, 0, CHUNK, this.#offset); n > 0; n = readSync(fd, buf, 0, CHUNK, this.#offset)) {
        this.#offset += n;
        const lines = (this.#rest + buf.toString('latin1', 0, n)).split('\n');
        this.#rest = lines.pop() ?? '';
        for (const line of lines) {
          const s = parseLine(line);
          if (s) this.#samples.push(s);
        }
      }
    } finally {
      closeSync(fd);
    }
    // nginx файлын төгсгөлд нэмж бичдэг (O_APPEND) тул огтолсны дараа эхнээс нь үргэлжилнэ.
    if (this.#offset > MAX_LOG_BYTES) {
      truncateSync(file);
      this.#offset = 0;
      this.#rest = '';
    }
  }

  summary(now = Date.now()): { canary: ReturnType<typeof stats>; stable: ReturnType<typeof stats> } {
    this.#read();
    const from = now - WINDOW_MS;
    return {
      canary: stats(this.#samples, 'canary', Math.max(from, this.#stages.since() ?? from)),
      stable: stats(this.#samples, 'stable', from),
    };
  }
}
