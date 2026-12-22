import type { Channel, Message, Outcome, Send } from './types';

export interface WorkerDb {
  claim(channel: Channel, limit: number): Promise<Message[]>;
  finish(messageId: string, r: Outcome, ms: number): Promise<string>;
}
export interface WorkerOptions {
  channel: Channel;
  send: Send;
  concurrency: number;
  pollMs: number;
  log: (level: 'warn' | 'info', text: string) => void;
}

const TRIP = 5;
const MAX_PAUSE_MS = 60_000;

/**
 * Нэг сувгийн давталт. Суваг бүр тусдаа тул SMTP гацсан ч Telegram, webhook саадгүй. Үйлчилгээ өөрөө (хүлээн авагч
 * биш) дараалан 5 удаа унавал түр завсарлана: мөрүүдийн оролдлогыг дэмий барахгүй.
 */
export class ChannelWorker {
  readonly counts = { sent: 0, retry: 0, failed: 0, stale: 0 };
  lastClaimAt = Date.now();
  #stopped = false;
  #wake: (() => void) | undefined;
  #failures = 0;
  #pausedUntil = 0;
  readonly #inflight = new Set<Promise<void>>();

  constructor(
    private readonly db: WorkerDb,
    private readonly o: WorkerOptions,
  ) {}

  get channel(): Channel {
    return this.o.channel;
  }
  get paused(): boolean {
    return this.#pausedUntil > Date.now();
  }

  async run(): Promise<void> {
    let dbFailures = 0;
    while (!this.#stopped) {
      const pause = this.#pausedUntil - Date.now();
      if (pause > 0) {
        // Завсарлага нь зориуд: процесс амьд.
        this.lastClaimAt = Date.now();
        await this.#sleep(Math.min(pause, 5_000));
        continue;
      }
      // Завсарлагын дараа эхлээд нэгээр турших.
      const room = (this.#failures >= TRIP ? 1 : this.o.concurrency) - this.#inflight.size;
      if (room <= 0) {
        await Promise.race(this.#inflight);
        continue;
      }
      try {
        const got = await this.db.claim(this.o.channel, room);
        this.lastClaimAt = Date.now();
        dbFailures = 0;
        for (const m of got) {
          const p: Promise<void> = this.#deliver(m).finally(() => {
            this.#inflight.delete(p);
            // Сул зай гарсан: дарааллаа шууд дахин үзнэ.
            this.#wake?.();
          });
          this.#inflight.add(p);
        }
        if (got.length === 0) await this.#sleep(this.o.pollMs);
      } catch (err) {
        dbFailures += 1;
        this.o.log('warn', `${this.o.channel}: дараалал уншиж чадсангүй: ${codeOf(err)}`);
        await this.#sleep(Math.min(this.o.pollMs * 2 ** dbFailures, 10_000));
      }
    }
    await Promise.all(this.#inflight);
  }

  /** Шинээр авахаа болиод явж буйг дуусгана. */
  stop(): void {
    this.#stopped = true;
    this.#wake?.();
  }

  async #deliver(m: Message): Promise<void> {
    const started = Date.now();
    let r: Outcome;
    try {
      r = await this.o.send(m);
    } catch (err) {
      this.o.log('warn', `${this.o.channel}: илгээгчийн алдаа ${m.message_id}: ${codeOf(err)}`);
      r = { ok: false, error: 'internal', code: null };
    }
    if (!r.ok && r.service) this.#serviceFailed(r);
    else this.#failures = 0;
    try {
      const result = await this.db.finish(m.message_id, r, Date.now() - started);
      if (result in this.counts) this.counts[result as keyof typeof this.counts] += 1;
      if (!r.ok) {
        this.o.log('info', `${this.o.channel}: ${m.message_id} ${result}: ${r.error}${r.code === null ? '' : ` ${String(r.code)}`}`);
      }
    } catch (err) {
      // Түрээс дуусахад дахин авагдана: илгээгдсэн бол давхардаж болно (дор хаяж нэг удаа).
      this.o.log('warn', `${this.o.channel}: үр дүн бичигдсэнгүй ${m.message_id}: ${codeOf(err)}`);
    }
  }

  #serviceFailed(r: { error: string; code: number | null }): void {
    this.#failures += 1;
    if (this.#failures < TRIP) return;
    const ms = Math.min(5_000 * 2 ** Math.min(this.#failures - TRIP, 6), MAX_PAUSE_MS);
    this.#pausedUntil = Date.now() + ms;
    this.o.log('warn', `${this.o.channel}: үйлчилгээ хариу өгөхгүй (${r.error} ${String(r.code ?? '')}), ${String(ms / 1000)} с завсарлав`);
  }

  #sleep(ms: number): Promise<void> {
    if (this.#stopped) return Promise.resolve();
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(t);
        this.#wake = undefined;
        resolve();
      };
      const t = setTimeout(done, ms);
      this.#wake = done;
    });
  }
}

/** Зөвхөн код: алдааны текстэд холболтын мөр, хаяг байж болно. */
function codeOf(err: unknown): string {
  const e = err as { code?: unknown; name?: unknown };
  if (typeof e.code === 'string') return e.code;
  return typeof e.name === 'string' ? e.name : 'unknown';
}
