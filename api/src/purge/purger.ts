import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import Redis from 'iovalkey';
import { PurgeDb, type PurgeJob } from '../db/purge-db';
import { KeycloakAdmin } from '../idp/keycloak-admin';
import { ObjectStorage } from '../storage/object-storage';
import { purgeHistory } from './purge-clickhouse';
import type { PurgeEnv } from './purge-env';
import { LEDGER, type PurgeIo, PurgeStepError, runPurge } from './run-purge';

type Log = (level: 'info' | 'warn', text: string) => void;
const HEARTBEAT_MS = 20_000;
const LEDGER_MS = 3_600_000;

export interface Purger {
  port: number;
  close(): Promise<void>;
}

class LeaseLost extends Error {}
class Shutdown extends Error {}

/** Гэрээ дууссан байгууллагыг устгагч (M09): баталсан ажлыг дарааллаас авна. /healthz, /metrics. */
export async function startPurger(env: PurgeEnv, log: Log): Promise<Purger> {
  const db = new PurgeDb({ connectionString: env.PURGE_DATABASE_URL, role: env.PURGE_DB_ROLE, timeoutMs: env.PURGE_DB_TIMEOUT_MS }, (code) => {
    log('warn', `сул холболтын алдаа ${code}`);
  });
  try {
    await db.assertSafe();
  } catch (err) {
    await db.close();
    throw err;
  }
  const storage = new ObjectStorage(env);
  const valkey = new Redis(env.VALKEY_URL, { lazyConnect: true, connectTimeout: 5_000, commandTimeout: 10_000, maxRetriesPerRequest: 1 });
  let valkeyUp = true;
  valkey.on('error', (err: Error) => {
    if (valkeyUp) log('warn', `valkey: ${err.message}`);
    valkeyUp = false;
  });
  valkey.on('ready', () => {
    valkeyUp = true;
  });
  const realm = (issuer: string, clientSecret: string): KeycloakAdmin =>
    new KeycloakAdmin({ issuer, clientId: env.PURGE_IDP_CLIENT_ID, clientSecret, timeoutMs: env.PURGE_IDP_TIMEOUT_MS, offMessage: 'realm тохируулаагүй' });
  const staff = realm(env.PURGE_USER_REALM_URL, env.PURGE_USER_IDP_CLIENT_SECRET);
  const drivers = realm(env.PURGE_DRIVER_REALM_URL, env.PURGE_DRIVER_IDP_CLIENT_SECRET);

  const io: PurgeIo = {
    db,
    storage,
    removeAccount: async (a) => {
      const kc = a.kind === 'driver' ? drivers : staff;
      return kc.done('DELETE /users/{id}', await kc.call('DELETE', `/users/${encodeURIComponent(a.subject)}`));
    },
    history: purgeHistory({
      url: env.CLICKHOUSE_URL,
      database: env.CLICKHOUSE_DATABASE,
      user: env.PURGE_CLICKHOUSE_USER,
      password: env.PURGE_CLICKHOUSE_PASSWORD,
      timeoutMs: env.PURGE_CLICKHOUSE_TIMEOUT_MS,
    }),
    // Түлхүүр бүр байгууллагаа `{…}`-д агуулна (state-store.ts).
    removeState: async (tenant) => {
      let cursor = '0';
      do {
        const [next, keys] = await valkey.scan(cursor, 'MATCH', `*{${tenant}}*`, 'COUNT', 1000);
        if (keys.length > 0) await valkey.unlink(...keys);
        cursor = next;
      } while (cursor !== '0');
    },
  };

  const stop = new AbortController();
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      if (stop.signal.aborted) {
        resolve();
        return;
      }
      const end = (): void => {
        clearTimeout(t);
        stop.signal.removeEventListener('abort', end);
        resolve();
      };
      const t = setTimeout(end, ms);
      stop.signal.addEventListener('abort', end);
    });
  const counts = { done: 0, error: 0 };
  let resurrected = 0;
  let ledgerAt = 0;
  let lastLoopAt = Date.now();

  const work = async (job: PurgeJob): Promise<void> => {
    const ctl = new AbortController();
    const signal = AbortSignal.any([stop.signal, ctl.signal]);
    const beat = setInterval(() => {
      lastLoopAt = Date.now();
      db.alive(job).then(
        (alive) => {
          if (!alive) ctl.abort(new LeaseLost('түрээс алдсан'));
        },
        // Сан түр унавал түрээс (2 мин) дуустал үргэлжилнэ.
        () => undefined,
      );
    }, HEARTBEAT_MS);
    log('info', `${job.tenant_id}: устгаж эхэллээ (${String(job.attempt)}-р оролдлого)`);
    try {
      await runPurge(job, io, { batch: env.PURGE_BATCH, waitMs: env.PURGE_WAIT_MS, pollMs: Math.min(env.PURGE_POLL_MS, 2_000), signal });
      counts.done += 1;
      log('info', `${job.tenant_id}: устгаж дууслаа`);
    } catch (err) {
      // Унтарч байна, эсвэл өөр процесс авсан: түрээс дуусахад үргэлжилнэ.
      if (signal.aborted) return;
      counts.error += 1;
      const step = err instanceof PurgeStepError ? err.step : 'internal';
      log('warn', `${job.tenant_id}: ${step}: ${describe(err)}`);
      await db.finish(job, step);
    } finally {
      clearInterval(beat);
    }
  };
  /** Нөөцөөс сэргээсэн санд устгасан байгууллага буцаж орж ирсэн эсэх. */
  const checkLedger = async (): Promise<void> => {
    const ids = (await storage.names(LEDGER)).map((k) => k.slice(LEDGER.length).replace(/\.json$/, ''));
    const back = ids.length === 0 ? [] : await db.resurrected(ids);
    resurrected = back.length;
    if (back.length > 0) log('warn', `устгасан байгууллага санд байна, дахин устгана (infra/runbooks/tenant-purge.md): ${back.join(', ')}`);
  };
  const loop = async (): Promise<void> => {
    let failures = 0;
    while (!stop.signal.aborted) {
      lastLoopAt = Date.now();
      try {
        const job = await db.claim();
        if (job) await work(job);
        else {
          if (Date.now() - ledgerAt > LEDGER_MS) {
            await checkLedger();
            ledgerAt = Date.now();
          }
          await sleep(env.PURGE_POLL_MS);
        }
        failures = 0;
      } catch (err) {
        failures += 1;
        log('warn', `дараалал: ${describe(err)}`);
        await sleep(Math.min(1_000 * 2 ** failures, 60_000));
      }
    }
  };

  const server = createServer((req, res) => {
    void respond(req.url ?? '').then(({ status, body }) => {
      res.writeHead(status, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' }).end(body);
    });
  });
  const respond = async (url: string): Promise<{ status: number; body: string }> => {
    if (url === '/healthz') {
      return Date.now() - lastLoopAt < env.PURGE_POLL_MS + 120_000 ? { status: 200, body: 'ok\n' } : { status: 503, body: 'гацсан\n' };
    }
    if (url !== '/metrics') return { status: 404, body: '' };
    const lines = [
      '# TYPE purge_attempts_total counter',
      ...Object.entries(counts).map(([k, n]) => `purge_attempts_total{result="${k}"} ${String(n)}`),
      '# TYPE purge_resurrected_tenants gauge',
      `purge_resurrected_tenants ${String(resurrected)}`,
    ];
    let up = 1;
    try {
      const b = await db.backlog();
      lines.push('# TYPE purge_tenants gauge', `purge_tenants{state="ready"} ${String(b.ready)}`, `purge_tenants{state="unfinished"} ${String(b.unfinished)}`);
      lines.push('# TYPE purge_oldest_unfinished_seconds gauge', `purge_oldest_unfinished_seconds ${String(b.oldest_s)}`);
    } catch {
      up = 0;
    }
    return { status: 200, body: [...lines, '# TYPE purge_db_up gauge', `purge_db_up ${String(up)}`, ''].join('\n') };
  };
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(env.PURGE_PORT, env.PURGE_HOST, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const main = loop();
  log('info', 'ажиллаж байна');
  return {
    port: (server.address() as AddressInfo).port,
    async close() {
      stop.abort(new Shutdown());
      await main;
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      valkey.disconnect();
      storage.onModuleDestroy();
      await db.close();
    },
  };
}

function describe(err: unknown): string {
  const e = err as { code?: unknown; message?: unknown; cause?: unknown };
  const own = [e.code, e.message].filter((x) => typeof x === 'string').join(' ');
  return e.cause === undefined ? own : `${own} (${describe(e.cause)})`;
}
