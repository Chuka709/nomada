import type { LoginEvent } from '../idp/login-events';

/** Хэний нэвтрэлт: ажилтан, жолооч, суурилуулагч тус бүр Keycloak-ийн өөр realm-д. */
export type LoginRealm = 'staff' | 'driver' | 'installer';
export interface LoginEventDb {
  loginEventsSince(realm: LoginRealm): Promise<Date | null>;
  recordLoginEvents(realm: LoginRealm, events: LoginEvent[]): Promise<number>;
}
export interface CollectorOptions {
  realm: LoginRealm;
  page: (from: Date, first: number, max: number) => Promise<LoginEvent[]>;
  pollMs: number;
  log: (level: 'warn' | 'info', text: string) => void;
  pageSize?: number;
}

/** Keycloak үйл явдлаа арай хоцорч, өөр дарааллаар бичиж болно: сүүлийн хэдэн минутыг дахин уншина (давхардахгүй). */
const OVERLAP_MS = 2 * 60_000;
/** Анхны удаа: Keycloak ингээд л хадгалдаг. */
const FIRST_MS = 7 * 86_400_000;
const MAX_PAUSE_MS = 5 * 60_000;

/** Нэвтрэлтийн түүхийг Keycloak-оос санд хуулна (M09). Хэд хэдэн процесс зэрэг ажиллавал зүгээр л давхар уншина. */
export class LoginEventCollector {
  readonly realm: LoginRealm;
  recorded = 0;
  lastSuccessAt: number | null = null;
  #failures = 0;

  constructor(
    private readonly db: LoginEventDb,
    private readonly o: CollectorOptions,
  ) {
    this.realm = o.realm;
  }

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await this.collect(signal);
        if (this.#failures > 0) this.o.log('info', `нэвтрэлтийн түүх (${this.realm}): дахин уншиж байна`);
        this.#failures = 0;
      } catch (err) {
        this.#failures += 1;
        // Тасалдал үргэлжлэх бүрт биш, эхлэхэд нь нэг удаа.
        if (this.#failures === 1) this.o.log('warn', `нэвтрэлтийн түүх (${this.realm}) уншиж чадсангүй: ${err instanceof Error ? err.name : 'алдаа'}`);
      }
      await sleep(Math.min(this.o.pollMs * 2 ** Math.min(this.#failures, 10), MAX_PAUSE_MS), signal);
    }
  }

  async collect(signal?: AbortSignal): Promise<void> {
    const since = (await this.db.loginEventsSince(this.realm))?.getTime() ?? Date.now() - FIRST_MS;
    const from = new Date(since - OVERLAP_MS);
    const size = this.o.pageSize ?? 500;
    for (let first = 0; ; first += size) {
      const events = await this.o.page(from, first, size);
      // Хоосон ч дуудна: хөтчийн нэр нөхөх, хуучныг цэвэрлэх нь мөн энэ функцэд.
      this.recorded += await this.db.recordLoginEvents(this.realm, events);
      if (events.length < size || signal?.aborted) break;
    }
    this.lastSuccessAt = Date.now();
  }
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
