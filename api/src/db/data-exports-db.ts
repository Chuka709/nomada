import { Pool } from 'pg';
import { z } from 'zod';
import type { ZipFile } from '../data-exports/zip-stream';
import type { ReportsDbOptions } from './reports-db';

const Job = z.object({
  tenant_id: z.string(), id: z.string(), attempt: z.number(), tenant_name: z.string(), timezone: z.string(), created_at: z.date(),
});
export type ExportJob = z.infer<typeof Job>;
const DataRows = z.array(z.object({ id: z.string(), data: z.record(z.string(), z.unknown()) }));
export type ExportOutcome = 'done' | 'retry' | 'failed' | 'release';

/** Өгөгдлийн багцын дараалал: `reports` процессын login, зөвхөн `gps_reports`-ийн функцүүд. */
export class DataExportsDb {
  readonly #pool: Pool;

  constructor(o: ReportsDbOptions, onIdleError: (code: string) => void) {
    this.#pool = new Pool({
      connectionString: o.connectionString,
      max: 2,
      connectionTimeoutMillis: o.connectTimeoutMs,
      idleTimeoutMillis: 30_000,
      statement_timeout: o.statementTimeoutMs,
      query_timeout: o.statementTimeoutMs + 5_000,
      application_name: 'nomada-data-exports',
    });
    this.#pool.on('error', (err: Error & { code?: string }) => {
      onIdleError(err.code ?? 'unknown');
    });
  }

  async claim(): Promise<ExportJob | null> {
    const { rows } = await this.#pool.query('SELECT * FROM app.claim_data_export()');
    return rows[0] === undefined ? null : Job.parse(rows[0]);
  }
  async progress(j: ExportJob, done: number): Promise<boolean> {
    const { rows } = await this.#pool.query<{ ok: boolean }>('SELECT app.data_export_progress($1, $2, $3, $4) AS ok', [j.tenant_id, j.id, j.attempt, done]);
    return rows[0]?.ok ?? false;
  }
  async slots(j: ExportJob): Promise<Set<string>> {
    const { rows } = await this.#pool.query<{ s: string }>('SELECT app.data_export_slots($1, $2, $3) AS s', [j.tenant_id, j.id, j.attempt]);
    return new Set(rows.map((r) => r.s));
  }
  async rows(j: ExportJob, set: string, after: string | null, limit: number): Promise<z.infer<typeof DataRows>> {
    const { rows } = await this.#pool.query('SELECT id::text, data FROM app.data_export_rows($1, $2, $3, $4, $5, $6)', [
      j.tenant_id, j.id, j.attempt, set, after, limit,
    ]);
    return DataRows.parse(rows);
  }
  async addFile(j: ExportJob, slot: string, f: ZipFile): Promise<void> {
    await this.#pool.query('SELECT app.add_data_export_file($1, $2, $3, $4, $5, $6, $7, $8, $9)', [
      j.tenant_id, j.id, j.attempt, slot, f.name, f.parts, f.crc, f.size, f.packed,
    ]);
  }
  async finish(j: ExportJob, outcome: ExportOutcome): Promise<string> {
    const { rows } = await this.#pool.query<{ r: string }>('SELECT app.finish_data_export($1, $2, $3, $4) AS r', [j.tenant_id, j.id, j.attempt, outcome]);
    return rows[0]?.r ?? 'stale';
  }
  async stale(limit: number): Promise<{ tenant_id: string; id: string }[]> {
    const { rows } = await this.#pool.query<{ tenant_id: string; id: string }>('SELECT tenant_id::text, id::text FROM app.stale_data_exports($1)', [limit]);
    return rows;
  }
  async clean(tenant: string, id: string): Promise<void> {
    await this.#pool.query('SELECT app.clean_data_export($1, $2)', [tenant, id]);
  }
  async backlog(): Promise<{ queued: number; running: number; oldest_s: number }> {
    const { rows } = await this.#pool.query<{ queued: number; running: number; oldest_s: number }>(
      'SELECT queued::int, running::int, oldest_s FROM app.data_export_backlog()',
    );
    return rows[0] ?? { queued: 0, running: 0, oldest_s: 0 };
  }
  close(): Promise<void> {
    return this.#pool.end();
  }
}
