import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ClickHouseClient, ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';
import { startRecomputer } from '../alerts/recomputer';
import { startExporter } from '../data-exports/exporter';
import { AlertRecomputesDb } from '../db/alert-recomputes-db';
import { DataExportsDb } from '../db/data-exports-db';
import { type ReportJob, ReportsDb, ReportsDbUnavailableError } from '../db/reports-db';
import { ObjectStorage, StorageUnavailableError } from '../storage/object-storage';
import { startUsageCollector } from '../usage/usage-collector';
import { startBriefs } from './morning-briefs';
import { readHarsh } from './harsh-reader';
import { startUnitUsage } from './unit-usage';
import { readBadTimes, readPoints } from './point-reader';
import { ReportRejected } from './rejected';
import { readSensorBuckets } from './sensor-reader';
import type { ReportsEnv } from './reports-env';
import { ReportCancelled, type ReportIo, runReport } from './run-report';

type Log = (level: 'info' | 'warn', text: string) => void;
const HEARTBEAT_MS = 2_000;
const CLEANUP_MS = 10 * 60_000;
const BILLING_MS = 10 * 60_000;
/** Нэг transaction-д боловсруулах хуваарь: сангийн хугацааны хязгаарт багтана. */
const SCHEDULE_BATCH = 5;
const STUCK_MS = 60_000;

export interface Reporter {
  port: number;
  /** Хугацаа дууссан тайланг одоо цэвэрлэнэ (тестэд). */
  cleanup(): Promise<void>;
  close(): Promise<void>;
}

/** Тайлан гаргагч (ADR-0020 §3): дарааллаас авч, ClickHouse-оос тооцож, S3-д бичнэ. /healthz, /metrics. */
export async function startReporter(env: ReportsEnv, log: Log): Promise<Reporter> {
  const dbOptions = {
    connectionString: env.REPORTS_DATABASE_URL,
    role: env.REPORTS_DB_ROLE,
    connectTimeoutMs: env.REPORTS_DB_CONNECT_TIMEOUT_MS,
    statementTimeoutMs: env.REPORTS_DB_STATEMENT_TIMEOUT_MS,
  };
  const onIdleError = (code: string): void => {
    log('warn', `сул холболтын алдаа ${code}`);
  };
  const db = new ReportsDb(dbOptions, onIdleError);
  try {
    await db.assertSafe();
  } catch (err) {
    await db.close();
    throw err;
  }
  const storage = new ObjectStorage(env);
  const ch = new ClickHouseClient({
    url: env.CLICKHOUSE_URL,
    database: env.CLICKHOUSE_DATABASE,
    user: env.REPORTS_CLICKHOUSE_USER,
    password: env.REPORTS_CLICKHOUSE_PASSWORD,
    timeoutMs: env.REPORTS_CLICKHOUSE_TIMEOUT_MS,
  });
  // Гэрээ дуусахад татах багц (M09): тусдаа дараалал, тайланг хүлээлгэхгүй.
  const exportsDb = new DataExportsDb(dbOptions, onIdleError);
  // Анхааруулгын дүрмийг өнгөрсөн хугацаанд дахин тооцох (M02).
  const recomputesDb = new AlertRecomputesDb(dbOptions, onIdleError);
  const io: ReportIo = {
    points: readPoints(ch),
    badTimes: readBadTimes(ch),
    zones: (job) => db.zones(job),
    alerts: (job, unit, from, to, limit) => db.alerts(job, unit, from, to, limit),
    routes: (job, unit) => db.routes(job, unit),
    sensors: (job, unit) => db.sensors(job, unit),
    assignments: (job, unit, from, to) => db.assignments(job, unit, from, to),
    harsh: readHarsh(ch),
    chat: (job, unit, from, to, limit) => db.chat(job, unit, from, to, limit),
    sensorBuckets: readSensorBuckets(ch),
    addresses: (lat, lon) => db.addresses(lat, lon),
    put: (key, body, type) => storage.put(key, body, type),
  };

  const counts: Record<string, number> = { done: 0, queued: 0, failed: 0, cancelled: 0, stale: 0 };
  let seconds = 0;
  let lastClaimAt = Date.now();
  let stopped = false;
  let wake: (() => void) | undefined;
  const running = new Set<Promise<void>>();

  const work = async (job: ReportJob): Promise<void> => {
    const started = performance.now();
    const ctl = new AbortController();
    const keys: string[] = [];
    let done = 0;
    const beat = setInterval(() => {
      db.progress(job, done).then(
        (alive) => {
          if (!alive) ctl.abort(new ReportCancelled());
        },
        // Сан түр унавал түрээс (2 мин) дуустал үргэлжилнэ.
        () => undefined,
      );
    }, HEARTBEAT_MS);
    const timer = setTimeout(() => {
      ctl.abort(new ReportRejected('timeout'));
    }, env.REPORTS_TIMEOUT_MS);
    let result: string;
    try {
      const r = await runReport(job, io, keys, {
        signal: ctl.signal,
        onProgress: (n) => {
          done = n;
        },
      });
      ctl.signal.throwIfAborted();
      try {
        result = await db.finish(job, { ok: true, result: r, keys });
        if (result === 'stale') await storage.removeQuietly(keys);
      } catch (err) {
        // Хариу ирээгүй ч санд «done» болсон байж магадгүй: файлыг устгахгүй. Болоогүй бол түрээс дуусаад дахин тооцно.
        log('warn', `тайлан ${job.id} дууссаныг бүртгэж чадсангүй: ${describe(err)}`);
        result = 'stale';
      }
    } catch (caught) {
      // Таслагдсан уншилтын алдааны жинхэнэ шалтгаан нь signal-д.
      const err: unknown = ctl.signal.aborted ? ctl.signal.reason : caught;
      await storage.removeQuietly(keys);
      if (err instanceof ReportCancelled) {
        result = 'cancelled';
      } else {
        const temporary = [ClickHouseUnavailableError, StorageUnavailableError, ReportsDbUnavailableError].some((T) => err instanceof T);
        const code = err instanceof ReportRejected ? err.code : temporary ? 'unavailable' : 'internal';
        if (code === 'internal' || temporary) log('warn', `тайлан ${job.id}: ${describe(err)}`);
        result = await db.finish(job, { ok: false, error: code, retry: temporary }).catch(() => 'stale');
      }
    } finally {
      clearInterval(beat);
      clearTimeout(timer);
    }
    counts[result] = (counts[result] ?? 0) + 1;
    seconds += (performance.now() - started) / 1000;
  };

  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(t);
        resolve();
      };
    });
  const loop = async (): Promise<void> => {
    let failures = 0;
    while (!stopped) {
      if (running.size >= env.REPORTS_CONCURRENCY) {
        // Завгүй байхад дараалал уншихгүй нь хэвийн.
        lastClaimAt = Date.now();
        await Promise.race([...running, sleep(env.REPORTS_POLL_MS)]);
        continue;
      }
      try {
        const job = await db.claim();
        lastClaimAt = Date.now();
        failures = 0;
        if (!job) {
          await sleep(env.REPORTS_POLL_MS);
          continue;
        }
        const p: Promise<void> = work(job)
          .catch((err: unknown) => {
            log('warn', `тайлан ${job.id}: ${describe(err)}`);
          })
          .finally(() => {
            running.delete(p);
            wake?.();
          });
        running.add(p);
      } catch (err) {
        failures += 1;
        log('warn', `дараалал уншиж чадсангүй: ${describe(err)}`);
        await sleep(Math.min(env.REPORTS_POLL_MS * 2 ** failures, 10_000));
      }
    }
    await Promise.all(running);
  };

  const schedule = async (): Promise<void> => {
    try {
      while (!stopped && (await db.enqueueDue(SCHEDULE_BATCH)) === SCHEDULE_BATCH);
    } catch (err) {
      log('warn', `хуваарь шалгаж чадсангүй: ${describe(err)}`);
    }
  };
  let scheduling = schedule();
  let scheduleTimer: NodeJS.Timeout | undefined;
  const scheduleNext = (): void => {
    void scheduling.then(() => {
      if (stopped) return;
      scheduleTimer = setTimeout(() => {
        scheduling = schedule();
        scheduleNext();
      }, env.REPORTS_SCHEDULE_POLL_MS);
    });
  };
  scheduleNext();

  const exporter = startExporter({ db: exportsDb, ch, storage }, { pollMs: Math.max(env.REPORTS_POLL_MS, 50), log, describe });

  const recomputer = startRecomputer({ db: recomputesDb, ch }, { pollMs: Math.max(env.REPORTS_POLL_MS, 50), log, describe });

  // Байгууллага бүрийн хэрэглээ (M09).
  const usage = startUsageCollector(db, ch, { log, describe });
  // Засварын гүйлт, мото цаг (ADR-0053).
  const unitUsage = startUnitUsage(db, (...a) => io.points(...a), { log, describe });
  const briefs = startBriefs(db, ch, { log, describe });

  const cleanup = async (): Promise<void> => {
    for (const r of await db.expired(100)) {
      if (r.object_keys.length > 0) await storage.removeQuietly(r.object_keys);
      await db.remove(r.tenant_id, r.id);
    }
    await exporter.cleanup();
  };
  const cleaner = setInterval(() => {
    cleanup().catch((err: unknown) => {
      log('warn', `хуучин тайлан цэвэрлэж чадсангүй: ${describe(err)}`);
    });
  }, CLEANUP_MS);

  // Төлбөр (ADR-0024): байгууллага бүрийн цагаар сар солигдмогц шинэ сар, нэхэмжлэлийн ноорог; дараа нь сануулга. Алдвал
  // дараагийн удаад нөхнө.
  const bill = async (): Promise<void> => {
    try {
      const units = await db.openBillingMonth();
      const drafts = await db.openInvoices();
      if (drafts.failed > 0) log('warn', `${String(drafts.failed)} байгууллагын нэхэмжлэлийн ноорог бүтсэнгүй, шалтгаан нь сангийн логт`);
      const reminders = await db.queueInvoiceReminders();
      if (units + drafts.changed + reminders > 0) {
        log('info', `төлбөр: ${String(units)} машин-сар, ${String(drafts.changed)} ноорог, ${String(reminders)} сануулга`);
      }
    } catch (err) {
      log('warn', `төлбөрийн ажил дуусаагүй: ${describe(err)}`);
    }
    // Тусдаа: төлбөр алдсан ч баримтын сануулга гарна.
    try {
      const mails = await db.queueDocumentReminders();
      if (mails > 0) log('info', `баримтын сануулга: ${String(mails)} и-мэйл`);
    } catch (err) {
      log('warn', `баримтын сануулга цуглуулж чадсангүй: ${describe(err)}`);
    }
    try {
      const mails = await db.queueMaintenanceReminders();
      if (mails > 0) log('info', `засварын сануулга: ${String(mails)} и-мэйл`);
    } catch (err) {
      log('warn', `засварын сануулга цуглуулж чадсангүй: ${describe(err)}`);
    }
  };
  let billing = bill();
  const openBilling = (): void => {
    billing = billing.then(bill);
  };
  const biller = setInterval(openBilling, BILLING_MS);

  const server = createServer((req, res) => {
    const send = (status: number, body: string): void => {
      res.writeHead(status, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' }).end(body);
    };
    if (req.url === '/healthz') {
      const ok = Date.now() - lastClaimAt < STUCK_MS;
      send(ok ? 200 : 503, ok ? 'ok\n' : 'гацсан\n');
      return;
    }
    if (req.url !== '/metrics') {
      send(404, '');
      return;
    }
    const lines = [
      '# TYPE reports_runs_total counter',
      ...Object.entries(counts).map(([k, v]) => `reports_runs_total{result="${k === 'queued' ? 'retry' : k}"} ${String(v)}`),
      '# TYPE reports_run_seconds_total counter',
      `reports_run_seconds_total ${seconds.toFixed(3)}`,
    ];
    lines.push(
      '# TYPE reports_data_exports_total counter',
      ...Object.entries(exporter.counts).map(([k, v]) => `reports_data_exports_total{result="${k === 'queued' ? 'retry' : k}"} ${String(v)}`),
    );
    lines.push(
      '# TYPE reports_alert_recomputes_total counter',
      ...Object.entries(recomputer.counts).map(([k, v]) => `reports_alert_recomputes_total{result="${k === 'queued' ? 'retry' : k}"} ${String(v)}`),
    );
    lines.push('# TYPE reports_usage_last_success_timestamp_seconds gauge', `reports_usage_last_success_timestamp_seconds ${String(usage.lastSuccess())}`);
    Promise.all([db.backlog(), exportsDb.backlog(), recomputesDb.backlog()])
      .then(
        ([b, x, r]) =>
          lines.push(
            '# TYPE reports_data_exports_pending gauge', `reports_data_exports_pending ${String(x.queued + x.running)}`,
            '# TYPE reports_data_exports_oldest_seconds gauge', `reports_data_exports_oldest_seconds ${String(x.oldest_s)}`,
            '# TYPE reports_alert_recomputes_pending gauge', `reports_alert_recomputes_pending ${String(r.pending)}`,
            '# TYPE reports_alert_recomputes_oldest_seconds gauge', `reports_alert_recomputes_oldest_seconds ${String(r.oldest_s)}`,
            '# TYPE reports_queued gauge', `reports_queued ${String(b.queued)}`,
            '# TYPE reports_running gauge', `reports_running ${String(b.running)}`,
            '# TYPE reports_oldest_queued_seconds gauge', `reports_oldest_queued_seconds ${String(b.oldest_s)}`,
            '# TYPE reports_schedule_lag_seconds gauge', `reports_schedule_lag_seconds ${String(b.schedule_lag_s)}`,
            '# TYPE reports_database_up gauge', 'reports_database_up 1',
          ),
        () => lines.push('# TYPE reports_database_up gauge', 'reports_database_up 0'),
      )
      .finally(() => {
        send(200, `${lines.join('\n')}\n`);
      });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(env.REPORTS_PORT, env.REPORTS_HOST, resolve);
  });
  const main = loop();
  log('info', 'ажиллаж байна');

  return {
    port: (server.address() as AddressInfo).port,
    cleanup,
    async close() {
      stopped = true;
      clearInterval(cleaner);
      clearInterval(biller);
      clearTimeout(scheduleTimer);
      wake?.();
      await Promise.all([main, scheduling, billing, exporter.stop(), recomputer.stop(), usage.stop(), unitUsage.stop(), briefs.stop()]);
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      storage.onModuleDestroy();
      await exportsDb.close();
      await recomputesDb.close();
      await db.close();
    },
  };
}

function describe(err: unknown): string {
  if (!(err instanceof Error)) return 'тодорхойгүй алдаа';
  const cause = err.cause instanceof Error ? `: ${err.cause.message}` : '';
  return `${err.message}${cause}`.slice(0, 300);
}
