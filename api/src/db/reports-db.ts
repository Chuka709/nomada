import { Pool } from 'pg';
import { z } from 'zod';
import type { ReportResult } from '../reports/result';
import { TABLES } from '../reports/tables';
import { assertSafeFunctionLogin } from './platform-login';

export interface ReportsDbOptions {
  connectionString: string;
  role: string;
  connectTimeoutMs: number;
  statementTimeoutMs: number;
}

const Job = z.object({
  tenant_id: z.string(),
  id: z.string(),
  attempt: z.number(),
  tenant_name: z.string(),
  tables: z.array(z.enum(TABLES)),
  scope_label: z.string(),
  from_date: z.string(),
  to_date: z.string(),
  timezone: z.string(),
  created_at: z.date(),
  units: z.array(z.object({ id: z.string(), name: z.string(), plate: z.string().nullable(), ignition: z.boolean() })),
  units_hidden: z.number(),
});
export type ReportJob = z.infer<typeof Job>;
export type Finish = { ok: true; result: ReportResult; keys: string[] } | { ok: false; error: string; retry: boolean };

/** `reports` процессын сан (ADR-0020 §3): `gps_reports`-д зөвшөөрсөн функцээс өөр эрхгүй. */
export class ReportsDb {
  readonly #pool: Pool;
  readonly #role: string;

  constructor(o: ReportsDbOptions, onIdleError: (code: string) => void) {
    this.#role = o.role;
    this.#pool = new Pool({
      connectionString: o.connectionString,
      max: 4,
      connectionTimeoutMillis: o.connectTimeoutMs,
      idleTimeoutMillis: 30_000,
      statement_timeout: o.statementTimeoutMs,
      query_timeout: o.statementTimeoutMs + 5_000,
      application_name: 'nomada-reports',
    });
    this.#pool.on('error', (err: Error & { code?: string }) => {
      onIdleError(err.code ?? 'unknown');
    });
  }

  assertSafe(): Promise<void> {
    return assertSafeFunctionLogin(this.#pool, this.#role, 'Reports');
  }

  async claim(): Promise<ReportJob | null> {
    const { rows } = await this.#pool.query('SELECT * FROM app.claim_report_run()');
    return rows[0] === undefined ? null : Job.parse(rows[0]);
  }

  /** false — цуцлагдсан эсвэл өөр процесс авсан. */
  async progress(j: ReportJob, done: number): Promise<boolean> {
    const { rows } = await this.#pool.query<{ ok: boolean }>('SELECT app.report_progress($1, $2, $3, $4) AS ok', [
      j.tenant_id, j.id, j.attempt, done,
    ]);
    return rows[0]?.ok ?? false;
  }

  async finish(j: ReportJob, f: Finish): Promise<string> {
    const { rows } = await this.#pool.query<{ r: string }>('SELECT app.finish_report_run($1, $2, $3, $4, $5, $6, $7) AS r', [
      j.tenant_id, j.id, j.attempt,
      ...(f.ok ? [JSON.stringify(f.result), f.keys, null, false] : [null, null, f.error, f.retry]),
    ]);
    return rows[0]?.r ?? 'stale';
  }

  async expired(limit: number): Promise<{ tenant_id: string; id: string; object_keys: string[] }[]> {
    const { rows } = await this.#pool.query<{ tenant_id: string; id: string; object_keys: string[] }>(
      'SELECT * FROM app.expired_report_runs($1)', [limit],
    );
    return rows;
  }
  async remove(tenantId: string, id: string): Promise<void> {
    await this.#pool.query('SELECT app.delete_report_run($1, $2)', [tenantId, id]);
  }

  async backlog(): Promise<{ queued: number; running: number; oldest_s: number }> {
    const { rows } = await this.#pool.query<{ queued: number; running: number; oldest_s: number }>(
      'SELECT queued::int AS queued, running::int AS running, oldest_s FROM app.report_backlog()',
    );
    return rows[0] ?? { queued: 0, running: 0, oldest_s: 0 };
  }

  close(): Promise<void> {
    return this.#pool.end();
  }
}
