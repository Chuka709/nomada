import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import Redis from 'iovalkey';
import { ClickHouseClient } from '../clickhouse/clickhouse-client';
import { DispatchDb, type EtaJob } from '../db/dispatch-db';
import { readPoints } from '../reports/point-reader';
import type { LatLon } from '../routes/route-plan';
import { type PlannedPath, RoutePlanner, RoutePlannerUnavailableError } from '../routing/route-planner';
import { StateStore } from '../state/state-store';
import { toUnitState } from '../state/unit-state';
import type { DispatchEnv } from './dispatch-env';
import { driveFactor, estimate, etaPoints, POSITION_MAX_AGE_MS, type TripSample, tripSamples } from './eta';

type Log = (level: 'info' | 'warn', text: string) => void;
const STUCK_MS = 60_000;
const HOUSEKEEP_MS = 60_000;
const FACTOR_DAYS = 30;

export interface Dispatcher {
  port: number;
  /** Нэг машины хурдны засварыг одоо шинэчилнэ (тестэд). false — тооцох машин алга. */
  refreshFactor(): Promise<boolean>;
  close(): Promise<void>;
}

/** Явж буй маршрут бүрийн ирэх цагийг `DISPATCH_EVERY_S` тутам тооцно. /healthz, /metrics. */
export async function startDispatcher(env: DispatchEnv, log: Log): Promise<Dispatcher> {
  const db = new DispatchDb(
    {
      connectionString: env.DISPATCH_DATABASE_URL,
      role: env.DISPATCH_DB_ROLE,
      connectTimeoutMs: env.DISPATCH_DB_CONNECT_TIMEOUT_MS,
      statementTimeoutMs: env.DISPATCH_DB_STATEMENT_TIMEOUT_MS,
    },
    (code) => {
      log('warn', `сул холболтын алдаа ${code}`);
    },
  );
  try {
    await db.assertSafe();
  } catch (err) {
    await db.close();
    throw err;
  }
  const valkey = new Redis(env.VALKEY_URL, {
    connectTimeout: env.VALKEY_CONNECT_TIMEOUT_MS,
    commandTimeout: env.VALKEY_COMMAND_TIMEOUT_MS,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    retryStrategy: (times: number) => Math.min(times * 100, 2_000),
  });
  let valkeyUp = true;
  valkey.on('error', (err: Error) => {
    if (valkeyUp) log('warn', `Valkey: ${err.message}`);
    valkeyUp = false;
  });
  valkey.on('ready', () => {
    valkeyUp = true;
  });
  const states = new StateStore(valkey);
  await states.onApplicationBootstrap();
  const planner = new RoutePlanner(env);
  const points = readPoints(
    new ClickHouseClient({
      url: env.CLICKHOUSE_URL,
      database: env.CLICKHOUSE_DATABASE,
      user: env.REPORTS_CLICKHOUSE_USER,
      password: env.REPORTS_CLICKHOUSE_PASSWORD,
      timeoutMs: env.DISPATCH_CLICKHOUSE_TIMEOUT_MS,
    }),
  );

  const counts: Record<string, number> = { ok: 0, notified: 0, stale: 0, position: 0, unavailable: 0, no_route: 0, failed: 0 };
  let factors = 0;
  let lastClaimAt = Date.now();
  let stopped = false;
  let wake: (() => void) | undefined;
  const stopping = new AbortController();

  const position = async (j: EtaJob): Promise<LatLon | null> => {
    const [raw] = await states.getMany(j.tenant_id, [j.unit_id]);
    const s = toUnitState(j.unit_id, raw ?? { pos: null, seenMs: null }, Date.now());
    if (!s.position || s.device_time === null || Date.now() - Date.parse(s.device_time) > POSITION_MAX_AGE_MS) return null;
    return { lat: s.position.lat, lon: s.position.lon };
  };
  const work = async (j: EtaJob): Promise<string> => {
    // Valkey унавал энд алдаа гарч «failed» болно: замын үйлчилгээг буруутгахгүй, тооцоо нь өөрөө хуучирна.
    const at = await position(j);
    if (!at) {
      await db.save(j, { error: 'position' });
      return 'position';
    }
    let road: PlannedPath | null;
    try {
      const via = etaPoints(j, at);
      road = via.length > 1 ? await planner.plan(via) : { legs: [], path: [] };
    } catch (err) {
      log('warn', `маршрут ${j.route_id}: ${describe(err)}`);
      await db.save(j, { error: 'unavailable' });
      return 'unavailable';
    }
    if (!road) {
      await db.save(j, { error: 'no_route' });
      return 'no_route';
    }
    return db.save(j, { ...estimate(j, road.legs, j.factor, Date.now()), position: at });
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
      try {
        const jobs = await db.claim(env.DISPATCH_CONCURRENCY, env.DISPATCH_EVERY_S);
        lastClaimAt = Date.now();
        failures = 0;
        await Promise.all(
          jobs.map(async (j) => {
            const r = await work(j).catch((err: unknown) => {
              log('warn', `маршрут ${j.route_id}: ${describe(err)}`);
              return 'failed';
            });
            counts[r] = (counts[r] ?? 0) + 1;
          }),
        );
        if (jobs.length < env.DISPATCH_CONCURRENCY) await sleep(env.DISPATCH_POLL_MS);
      } catch (err) {
        failures += 1;
        log('warn', `маршрут уншиж чадсангүй: ${describe(err)}`);
        await sleep(Math.min(env.DISPATCH_POLL_MS * 2 ** failures, 10_000));
      }
    }
  };

  const refreshFactor = async (): Promise<boolean> => {
    const unit = await db.claimFactor();
    if (!unit) return false;
    const now = Date.now();
    const trips = tripSamples(
      await points(unit.tenant_id, unit.unit_id, now - FACTOR_DAYS * 86_400_000, now, AbortSignal.any([stopping.signal, AbortSignal.timeout(env.DISPATCH_CLICKHOUSE_TIMEOUT_MS)])),
    );
    const pairs: { trip: TripSample; road: PlannedPath['legs'][number] }[] = [];
    for (const trip of trips) {
      if (stopped) return true;
      const leg = (await planner.plan([trip.from, trip.to]))?.legs[0];
      if (leg) pairs.push({ trip, road: leg });
    }
    const f = driveFactor(pairs);
    await db.saveFactor(unit, f.factor, f.trips);
    factors += 1;
    return true;
  };
  const housekeep = async (): Promise<void> => {
    while (!stopped) {
      try {
        await db.stopTracking();
        while (!stopping.signal.aborted && (await refreshFactor()));
      } catch (err) {
        // Замын үйлчилгээ, ClickHouse түр унавал өмнөх засвараар үргэлжилнэ.
        if (!stopping.signal.aborted) log('warn', `хурдны засвар: ${describe(err)}`);
      }
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(t);
          stopping.signal.removeEventListener('abort', done);
          resolve();
        };
        const t = setTimeout(done, HOUSEKEEP_MS);
        stopping.signal.addEventListener('abort', done);
        if (stopped) done();
      });
    }
  };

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
      '# TYPE dispatch_etas_total counter',
      ...Object.entries(counts).map(([k, v]) => `dispatch_etas_total{result="${k}"} ${String(v)}`),
      '# TYPE dispatch_drive_factors_total counter',
      `dispatch_drive_factors_total ${String(factors)}`,
    ];
    db.backlog()
      .then(
        (b) =>
          lines.push(
            '# TYPE dispatch_active_routes gauge', `dispatch_active_routes ${String(b.active)}`,
            '# TYPE dispatch_oldest_eta_seconds gauge', `dispatch_oldest_eta_seconds ${String(b.oldest_s)}`,
            '# TYPE dispatch_database_up gauge', 'dispatch_database_up 1',
          ),
        () => lines.push('# TYPE dispatch_database_up gauge', 'dispatch_database_up 0'),
      )
      .finally(() => {
        send(200, `${lines.join('\n')}\n`);
      });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(env.DISPATCH_PORT, env.DISPATCH_HOST, resolve);
  });
  const running = [loop(), housekeep()];
  log('info', 'ажиллаж байна');

  return {
    port: (server.address() as AddressInfo).port,
    refreshFactor,
    async close() {
      stopped = true;
      stopping.abort();
      wake?.();
      await Promise.all(running);
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      states.onModuleDestroy();
      await db.close();
    },
  };
}

function describe(err: unknown): string {
  if (!(err instanceof Error)) return 'тодорхойгүй алдаа';
  const cause = err instanceof RoutePlannerUnavailableError && err.cause instanceof Error ? `: ${err.cause.message}` : '';
  return `${err.message}${cause}`.slice(0, 300);
}
