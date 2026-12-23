import { Pool } from 'pg';
import { z } from 'zod';
import type { StopEta } from '../dispatch/eta';
import type { LatLon } from '../routes/route-plan';
import { assertSafeFunctionLogin } from './platform-login';

const Point = z.object({ lat: z.number(), lon: z.number() });
const Job = z.object({
  tenant_id: z.string(),
  route_id: z.string(),
  unit_id: z.string(),
  version: z.number(),
  factor: z.number(),
  back: Point.nullable(),
  stops: z.array(
    Point.extend({
      id: z.string(),
      service_s: z.number(),
      arrived_at: z.string().nullable(),
      departed_at: z.string().nullable(),
      open: z.boolean(),
      from: z.string().nullable(),
      to: z.string().nullable(),
    }),
  ),
});
export type EtaJob = z.infer<typeof Job>;
export type EtaError = 'position' | 'unavailable' | 'no_route';

/** `dispatch` процессын сан (ADR-0021 §5): `gps_dispatch`-д зөвшөөрсөн функцээс өөр эрхгүй. */
export class DispatchDb {
  readonly #pool: Pool;
  readonly #role: string;

  constructor(
    o: { connectionString: string; role: string; connectTimeoutMs: number; statementTimeoutMs: number },
    onIdleError: (code: string) => void,
  ) {
    this.#role = o.role;
    this.#pool = new Pool({
      connectionString: o.connectionString,
      max: 4,
      connectionTimeoutMillis: o.connectTimeoutMs,
      idleTimeoutMillis: 30_000,
      statement_timeout: o.statementTimeoutMs,
      query_timeout: o.statementTimeoutMs + 5_000,
      application_name: 'nomada-dispatch',
    });
    this.#pool.on('error', (err: Error & { code?: string }) => {
      onIdleError(err.code ?? 'unknown');
    });
  }

  assertSafe(): Promise<void> {
    return assertSafeFunctionLogin(this.#pool, this.#role, 'Dispatch');
  }

  async claim(limit: number, everyS: number): Promise<EtaJob[]> {
    const { rows } = await this.#pool.query<{ j: unknown }>('SELECT j FROM app.claim_route_etas($1, $2) j', [limit, everyS]);
    return rows.map((r) => Job.parse(r.j));
  }

  /** notified — хоцрохыг анх удаа мэдэгдсэн; stale — маршрут өөрчлөгдсөн, дууссан. */
  async save(j: EtaJob, r: { end_at: string; stops: StopEta[]; position: LatLon } | { error: EtaError }): Promise<string> {
    const args = 'error' in r ? [r.error, null, null, null, null] : [null, r.end_at, JSON.stringify(r.stops), r.position.lat, r.position.lon];
    const { rows } = await this.#pool.query<{ r: string }>('SELECT app.save_route_eta($1, $2, $3, $4, $5, $6, $7, $8) AS r', [
      j.tenant_id, j.route_id, j.version, ...args,
    ]);
    return rows[0]?.r ?? 'stale';
  }

  async stopTracking(): Promise<number> {
    const { rows } = await this.#pool.query<{ n: number }>('SELECT app.stop_tracking() AS n');
    return rows[0]?.n ?? 0;
  }

  async claimFactor(): Promise<{ tenant_id: string; unit_id: string } | null> {
    const { rows } = await this.#pool.query<{ tenant_id: string; unit_id: string }>('SELECT tenant_id, unit_id FROM app.claim_drive_factor()');
    return rows[0] ?? null;
  }
  async saveFactor(u: { tenant_id: string; unit_id: string }, factor: number, trips: number): Promise<void> {
    await this.#pool.query('SELECT app.save_drive_factor($1, $2, $3, $4)', [u.tenant_id, u.unit_id, factor, trips]);
  }

  async backlog(): Promise<{ active: number; oldest_s: number }> {
    const { rows } = await this.#pool.query<{ active: number; oldest_s: number }>(
      'SELECT active::int AS active, oldest_s FROM app.dispatch_backlog()',
    );
    return rows[0] ?? { active: 0, oldest_s: 0 };
  }

  close(): Promise<void> {
    return this.#pool.end();
  }
}
