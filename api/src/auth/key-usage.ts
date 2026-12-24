import type { ServerResponse } from 'node:http';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { DatabaseService } from '../db/database.service';

export const USAGE_DAYS = 90;
const FLUSH_MS = 10_000;
const HOUR_MS = 3_600_000;
/** Систем хариуг хүлээлгүй салсан (nginx-ийн 499-тэй ижил утга). */
const CLIENT_GONE = 499;

// Түлхүүр устсан бол алгасна. Мөрийг эрэмбэлж бичнэ: олон процесс зэрэг нэмэхэд бие биеэ түгжихгүй.
const ADD_SQL = `INSERT INTO api_key_usage AS u (tenant_id, api_key_id, day, status, requests)
  SELECT k.tenant_id, k.id, (to_timestamp(x.hour * 3600) AT TIME ZONE t.timezone)::date, x.status, sum(x.n)
    FROM jsonb_to_recordset($2::jsonb) AS x(key uuid, hour bigint, status smallint, n bigint)
    JOIN api_keys k ON k.tenant_id = $1 AND k.id = x.key JOIN tenants t ON t.id = k.tenant_id
   GROUP BY 1, 2, 3, 4 ORDER BY 2, 3, 4
  ON CONFLICT (tenant_id, api_key_id, day, status) DO UPDATE SET requests = u.requests + excluded.requests`;
const CLEAN_SQL = `DELETE FROM api_key_usage
  WHERE tenant_id = $1 AND api_key_id = ANY($2::uuid[]) AND day < (now() - interval '${String(USAGE_DAYS + 1)} days')::date`;

interface Count {
  key: string;
  hour: number;
  status: number;
  n: number;
}

/** API түлхүүрийн хүсэлтийг хариуны кодоор тоолно. Хүсэлт санг хүлээхгүй: санах ойд тоолж, тогтмол нэмнэ. */
@Injectable()
export class KeyUsage implements OnApplicationBootstrap, OnModuleDestroy {
  readonly #log = new Logger('KeyUsage');
  /** tenant → (түлхүүр|цаг|код → тоо). */
  #counts = new Map<string, Map<string, Count>>();
  #timer: NodeJS.Timeout | undefined;
  #running: Promise<void> = Promise.resolve();

  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  onApplicationBootstrap(): void {
    this.#timer = setInterval(() => void this.flush(), FLUSH_MS);
    this.#timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.#timer);
    await this.flush();
  }

  /** Хариу дуусахад нь тоолно: guard-ын 403, 429 ч, controller-ийн алдаа ч орно. */
  track(res: ServerResponse, tenantId: string, keyId: string): void {
    let done = false;
    const count = (status: number): void => {
      if (done) return;
      done = true;
      this.#add(tenantId, { key: keyId, hour: Math.floor(Date.now() / HOUR_MS), status, n: 1 });
    };
    res.once('finish', () => { count(res.statusCode); });
    res.once('close', () => { count(CLIENT_GONE); });
  }

  flush(): Promise<void> {
    this.#running = this.#running.then(() => this.#write());
    return this.#running;
  }

  #add(tenantId: string, c: Count): void {
    const m = this.#counts.get(tenantId) ?? new Map<string, Count>();
    this.#counts.set(tenantId, m);
    const id = `${c.key}|${String(c.hour)}|${String(c.status)}`;
    const old = m.get(id);
    if (old) old.n += c.n;
    else m.set(id, { ...c });
  }

  async #write(): Promise<void> {
    const taken = this.#counts;
    this.#counts = new Map();
    for (const [tenantId, m] of taken) {
      const rows = [...m.values()];
      try {
        await this.db.withTenant(tenantId, async (tx) => {
          await tx.query(ADD_SQL, [tenantId, JSON.stringify(rows)]);
          await tx.query(CLEAN_SQL, [tenantId, [...new Set(rows.map((r) => r.key))]]);
        });
      } catch (err) {
        // Дараагийн удаа дахин оролдоно: тоо алдагдахгүй. Сан унасан үед түлхүүр ч шалгагдахгүй тул хуримтлал өсөхгүй.
        for (const r of rows) this.#add(tenantId, r);
        this.#log.warn(`API түлхүүрийн хэрэглээг бичиж чадсангүй: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}
