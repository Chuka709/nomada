import { setTimeout as sleep } from 'node:timers/promises';

export interface AuditPurgeDb {
  /** Хугацаа дууссан мөрөөс `limit` хүртэлхийг устгаж, тоог нь буцаана. */
  purgeAuditLog(limit: number): Promise<number>;
}
export interface AuditPurgeOptions {
  log: (level: 'warn' | 'info', text: string) => void;
  everyMs?: number;
  retryMs?: number;
  batch?: number;
}

/** Үйлдлийн бүртгэлийн 1 жилээс хуучин мөрийг цаг тутам устгана (M09). Хугацааг сан өөрөө шалгана (`app.purge_audit_log`). */
export class AuditPurge {
  deleted = 0;
  lastSuccessAt: number | null = null;
  #failing = false;

  constructor(
    private readonly db: AuditPurgeDb,
    private readonly o: AuditPurgeOptions,
  ) {}

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await this.purge(signal);
        if (this.#failing) this.o.log('info', 'үйлдлийн бүртгэл: хуучныг дахин цэвэрлэж байна');
        this.#failing = false;
      } catch (err) {
        if (!this.#failing) this.o.log('warn', `үйлдлийн бүртгэлийн хуучныг цэвэрлэж чадсангүй: ${err instanceof Error ? err.name : 'алдаа'}`);
        this.#failing = true;
      }
      await sleep(this.#failing ? (this.o.retryMs ?? 5 * 60_000) : (this.o.everyMs ?? 3_600_000), undefined, { signal }).catch(() => undefined);
    }
  }

  /** Багцаар: удаан түгжээ, хугацаа хэтрэлтгүй. */
  async purge(signal?: AbortSignal): Promise<void> {
    const batch = this.o.batch ?? 5_000;
    for (;;) {
      const n = await this.db.purgeAuditLog(batch);
      this.deleted += n;
      if (n < batch) break;
      if (signal?.aborted) return;
    }
    this.lastSuccessAt = Date.now();
  }
}
