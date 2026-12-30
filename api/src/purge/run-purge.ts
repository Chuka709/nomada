import { setTimeout as sleep } from 'node:timers/promises';
import type { PurgeAccount, PurgeCount, PurgeJob } from '../db/purge-db';

/** Объект сан дахь байгууллагын бүх угтвар. Шинэ угтвар нэмбэл test/unit/run-purge.test.ts унана. */
export const filePrefixes = (tenant: string): string[] => ['t', 'reports', 'exports'].map((kind) => `${kind}/${tenant}/`);
/** Устгасны тэмдэг: сан нөөцөөс сэргэвэл дахин амилсан байгууллагыг илрүүлнэ. Хувийн мэдээлэлгүй. */
export const LEDGER = 'purged/';
export const ledgerKey = (tenant: string): string => `${LEDGER}${tenant}.json`;

export type PurgeStep = 'accounts' | 'rows' | 'files' | 'clickhouse' | 'valkey' | 'outbox' | 'finish';
export class PurgeStepError extends Error {
  constructor(
    readonly step: PurgeStep,
    cause: unknown,
  ) {
    super(`алхам ${step}`, { cause });
  }
}

export interface PurgeIo {
  db: {
    accounts(j: PurgeJob): Promise<PurgeAccount[]>;
    deleteRows(j: PurgeJob, limit: number): Promise<boolean>;
    deleteOutbox(j: PurgeJob, limit: number): Promise<{ deleted: number; pending: number }>;
    count(j: PurgeJob, key: PurgeCount, n: number): Promise<void>;
    finish(j: PurgeJob, error: string | null): Promise<void>;
  };
  /** Бүртгэл байхгүй болсон бол `false`. */
  removeAccount(a: PurgeAccount): Promise<boolean>;
  storage: { removePrefix(prefix: string): Promise<number>; put(key: string, body: Buffer, type: string): Promise<void> };
  history: {
    rows(table: PurgeTable, tenant: string): Promise<number>;
    /** Энэ байгууллагын дуусаагүй mutation. Амжилтгүй болсон бол алдаа шиднэ. */
    deleting(table: PurgeTable, tenant: string): Promise<boolean>;
    delete(table: PurgeTable, tenant: string): Promise<void>;
  };
  removeState(tenant: string): Promise<void>;
}
export const PURGE_TABLES = ['positions', 'raw_packets', 'device_connections'] as const;
export type PurgeTable = (typeof PURGE_TABLES)[number];

/**
 * Нэг байгууллагыг устгана. Алхам бүр давтагдаж болно: тасарвал дараагийн оролдлого эхнээс нь гүйж, устсаныг алгасна.
 * Бүртгэл эхэлж: хэн нь болохыг сангийн мөр хэлдэг. Мөр нь файлаас өмнө: мөргүй бол шинэ файл нэмэгдэхгүй.
 */
export async function runPurge(job: PurgeJob, io: PurgeIo, o: { batch: number; waitMs: number; pollMs: number; signal: AbortSignal }): Promise<void> {
  const step = async (name: PurgeStep, work: () => Promise<void>): Promise<void> => {
    o.signal.throwIfAborted();
    try {
      await work();
    } catch (err) {
      o.signal.throwIfAborted();
      throw new PurgeStepError(name, err);
    }
  };
  const until = async (done: () => Promise<boolean>): Promise<void> => {
    const deadline = Date.now() + o.waitMs;
    while (!(await done())) {
      if (Date.now() > deadline) throw new Error('хүлээх хугацаа дууссан');
      await sleep(o.pollMs, undefined, { signal: o.signal });
    }
  };

  await step('accounts', async () => {
    for (const a of await io.db.accounts(job)) {
      o.signal.throwIfAborted();
      if (await io.removeAccount(a)) await io.db.count(job, 'accounts', 1);
    }
  });
  await step('rows', async () => {
    while (await io.db.deleteRows(job, o.batch)) o.signal.throwIfAborted();
  });
  const files = async (): Promise<void> => {
    for (const p of filePrefixes(job.tenant_id)) await io.db.count(job, 'files', await io.storage.removePrefix(p));
  };
  await step('files', files);
  await step('clickhouse', async () => {
    for (const t of PURGE_TABLES) {
      await until(async () => {
        const left = await io.history.rows(t, job.tenant_id);
        if (left === 0) return true;
        // Өмнөх оролдлогын mutation ажиллаж байвал хоёр дахийг нэмэхгүй: том хэсгүүдийг дахин бичүүлнэ.
        if (!(await io.history.deleting(t, job.tenant_id))) {
          await io.history.delete(t, job.tenant_id);
          await io.db.count(job, t, left);
        }
        return false;
      });
    }
  });
  await step('valkey', () => io.removeState(job.tenant_id));
  await step('outbox', () =>
    until(async () => {
      const r = await io.db.deleteOutbox(job, o.batch);
      return r.deleted === 0 && r.pending === 0;
    }),
  );
  await step('finish', async () => {
    // Мөр нь устах үед ажиллаж байсан тайлан, багц файлаа хожуу бичсэн байж болно.
    await files();
    await io.storage.put(ledgerKey(job.tenant_id), Buffer.from(JSON.stringify({ tenant_id: job.tenant_id, purged_at: new Date().toISOString() })), 'application/json');
    await io.db.finish(job, null);
  });
}
