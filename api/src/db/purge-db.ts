import { Pool } from 'pg';
import { z } from 'zod';
import { assertSafeFunctionLogin } from './platform-login';

const Job = z.object({ id: z.string(), tenant_id: z.uuid(), attempt: z.number() });
export type PurgeJob = z.infer<typeof Job>;
export interface PurgeAccount {
  kind: string;
  subject: string;
}
export type PurgeCount = 'files' | 'accounts' | 'positions' | 'raw_packets' | 'device_connections';

/** Гэрээ дууссан байгууллагыг устгах дараалал: `purge` процессын login, зөвхөн `gps_purge`-ийн функцүүд. */
export class PurgeDb {
  readonly #pool: Pool;

  constructor(
    private readonly o: { connectionString: string; role: string; timeoutMs: number },
    onIdleError: (code: string) => void,
  ) {
    this.#pool = new Pool({
      connectionString: o.connectionString,
      max: 2,
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
      statement_timeout: o.timeoutMs,
      query_timeout: o.timeoutMs + 5_000,
      application_name: 'nomada-purge',
    });
    this.#pool.on('error', (err: Error & { code?: string }) => {
      onIdleError(err.code ?? 'unknown');
    });
  }
  assertSafe(): Promise<void> {
    return assertSafeFunctionLogin(this.#pool, this.o.role, 'Purge');
  }

  async claim(): Promise<PurgeJob | null> {
    const { rows } = await this.#pool.query('SELECT id::text, tenant_id::text, attempt FROM app.claim_tenant_purge()');
    return rows[0] === undefined ? null : Job.parse(rows[0]);
  }
  async alive(j: PurgeJob): Promise<boolean> {
    const { rows } = await this.#pool.query<{ ok: boolean }>('SELECT app.tenant_purge_alive($1, $2) AS ok', [j.id, j.attempt]);
    return rows[0]?.ok ?? false;
  }
  async accounts(j: PurgeJob): Promise<PurgeAccount[]> {
    const { rows } = await this.#pool.query<PurgeAccount>('SELECT kind, subject FROM app.tenant_purge_accounts($1, $2)', [j.id, j.attempt]);
    return rows;
  }
  /** Нэг багц. Үлдсэн мөр байхгүй бол `false`. */
  async deleteRows(j: PurgeJob, limit: number): Promise<boolean> {
    const { rows } = await this.#pool.query<{ t: string | null }>('SELECT app.purge_tenant_rows($1, $2, $3) AS t', [j.id, j.attempt, limit]);
    return (rows[0]?.t ?? null) !== null;
  }
  async deleteOutbox(j: PurgeJob, limit: number): Promise<{ deleted: number; pending: number }> {
    const { rows } = await this.#pool.query<{ deleted: number; pending: number }>(
      'SELECT deleted, pending::int AS pending FROM app.purge_outbox($1, $2, $3)',
      [j.id, j.attempt, limit],
    );
    return rows[0] ?? { deleted: 0, pending: 0 };
  }
  async count(j: PurgeJob, key: PurgeCount, n: number): Promise<void> {
    if (n > 0) await this.#pool.query('SELECT app.tenant_purge_count($1, $2, $3, $4)', [j.id, j.attempt, key, n]);
  }
  /** `error` null — бүгд устсан (сан өөрөө дахин шалгана). */
  async finish(j: PurgeJob, error: string | null): Promise<void> {
    await this.#pool.query('SELECT app.finish_tenant_purge($1, $2, $3)', [j.id, j.attempt, error]);
  }
  async resurrected(tenants: string[]): Promise<string[]> {
    const { rows } = await this.#pool.query<{ id: string }>('SELECT x::text AS id FROM app.resurrected_tenants($1::uuid[]) x', [tenants]);
    return rows.map((r) => r.id);
  }
  async backlog(): Promise<{ ready: number; unfinished: number; oldest_s: number }> {
    const { rows } = await this.#pool.query<{ ready: number; unfinished: number; oldest_s: number }>('SELECT * FROM app.tenant_purge_backlog()');
    return rows[0] ?? { ready: 0, unfinished: 0, oldest_s: 0 };
  }
  close(): Promise<void> {
    return this.#pool.end();
  }
}
