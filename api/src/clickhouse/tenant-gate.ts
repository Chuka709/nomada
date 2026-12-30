/** Нэг байгууллагын зэрэг явах асуулгын тоо (энэ процесст). Илүү нь дараалалд орж, хугацаандаа ээлж ирэхгүй бол `false`. */
export class TenantGate {
  readonly #running = new Map<string, number>();
  readonly #waiting = new Map<string, (() => void)[]>();

  constructor(private readonly max: number) {}

  async enter(tenant: string, waitMs: number, signal?: AbortSignal): Promise<boolean> {
    const n = this.#running.get(tenant) ?? 0;
    if (n < this.max) {
      this.#running.set(tenant, n + 1);
      return true;
    }
    if (signal?.aborted) return false;
    return new Promise((resolve) => {
      const queue = this.#waiting.get(tenant) ?? [];
      this.#waiting.set(tenant, queue);
      const done = (ok: boolean): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', giveUp);
        resolve(ok);
      };
      const next = (): void => {
        done(true);
      };
      const giveUp = (): void => {
        const i = queue.indexOf(next);
        if (i >= 0) queue.splice(i, 1);
        if (queue.length === 0 && this.#waiting.get(tenant) === queue) this.#waiting.delete(tenant);
        done(false);
      };
      const timer = setTimeout(giveUp, waitMs);
      signal?.addEventListener('abort', giveUp, { once: true });
      queue.push(next);
    });
  }

  /** Суларсан байрыг хүлээж байгаа эхнийхэд шууд шилжүүлнэ: тоо өөрчлөгдөхгүй. */
  leave(tenant: string): void {
    const queue = this.#waiting.get(tenant);
    const next = queue?.shift();
    if (queue?.length === 0) this.#waiting.delete(tenant);
    if (next) {
      next();
      return;
    }
    const n = (this.#running.get(tenant) ?? 1) - 1;
    if (n > 0) this.#running.set(tenant, n);
    else this.#running.delete(tenant);
  }
}
