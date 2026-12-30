// Үе шат: nginx-ийн шалгадаг хоёр файл ба түүх. Файл байгаа эсэх нь цорын ганц үнэн.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Stage = 'off' | 'early' | 'all';

export class Stages {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(join(dir, 'log'), { recursive: true });
  }

  get logFile(): string {
    return join(this.dir, 'log', 'access.log');
  }

  current(): Stage {
    if (existsSync(join(this.dir, 'all'))) return 'all';
    return existsSync(join(this.dir, 'early')) ? 'early' : 'off';
  }

  /** Одоогийн үе шат эхэлсэн цаг, unix мс. */
  since(): number | null {
    const stage = this.current();
    return stage === 'off' ? null : statSync(join(this.dir, stage)).mtimeMs;
  }

  set(stage: Stage, reason: string, now = new Date()): void {
    // Нэмэхээс өмнө хасахгүй: `early` → `all` шилжихэд цөөн байгууллага завсарт нь хуучин хувилбар руу буцахгүй.
    if (stage !== 'off') writeFileSync(join(this.dir, stage), '');
    for (const s of ['all', 'early'] as const) if (s !== stage) rmSync(join(this.dir, s), { force: true });
    appendFileSync(join(this.dir, 'history.log'), `${now.toISOString()} ${stage} ${reason.replace(/\s+/g, ' ')}\n`);
  }

  history(): string[] {
    const file = join(this.dir, 'history.log');
    return existsSync(file) ? readFileSync(file, 'utf8').trimEnd().split('\n') : [];
  }

  beat(): void {
    writeFileSync(join(this.dir, 'watch.alive'), '');
  }

  /** Хянагч ажиллаж байгаа эсэх: түүнгүйгээр шинэ хувилбар гаргахгүй. */
  watched(now = Date.now()): boolean {
    const file = join(this.dir, 'watch.alive');
    return existsSync(file) && now - statSync(file).mtimeMs < 30_000;
  }
}
