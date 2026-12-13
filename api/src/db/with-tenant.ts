import type { Pool, PoolClient, QueryResultRow } from 'pg';

// Санд хандах ганц хаалга (CLAUDE.md дүрэм 9, docs/14, docs/15 «PostgreSQL + RLS»).
//
// Transaction бүрт:
//   BEGIN
//   set_config('role', <app role>, true)          = SET LOCAL ROLE — холбогдсон хэрэглэгч эзэн/superuser
//                                                   байсан ч RLS үйлчилнэ (local-д `gps` superuser).
//   set_config('app.tenant_id', <uuid>, true)     = SET LOCAL — app.current_tenant_id()-ийн эх сурвалж
//   set_config('statement_timeout', <ms>, true)
//   … fn(tx) …
//   COMMIT / ROLLBACK
// `true` (is_local) тул бүгд transaction дуусахад арилна: PgBouncer transaction mode-д дараагийн
// клиент рүү дамжихгүй. Энгийн `SET` хориотой.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class InvalidTenantIdError extends Error {
  constructor() {
    super('tenant_id буруу (UUID байх ёстой)');
    this.name = 'InvalidTenantIdError';
  }
}

export function parseTenantId(value: unknown): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new InvalidTenantIdError();
  return value.toLowerCase();
}

export interface WithTenantOptions {
  appRole: string;
  statementTimeoutMs: number;
}

/** fn-д өгөх хандалт: зөвхөн параметртэй асуулга. Холболт, transaction-ийг удирдах боломжгүй. */
export interface TenantTx {
  query<R extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]): Promise<R[]>;
}

const SET_CONTEXT_SQL = `SELECT set_config('role', $1, true),
       set_config('app.tenant_id', $2, true),
       set_config('statement_timeout', $3, true)`;

export async function withTenant<T>(
  pool: Pool,
  tenantId: string,
  fn: (tx: TenantTx) => Promise<T>,
  options: WithTenantOptions,
): Promise<T> {
  const id = parseTenantId(tenantId);
  const client: PoolClient = await pool.connect();
  let open = true;
  // Transaction дууссаны дараа tx-ийг (жишээ нь хадгалсан closure-оос) ашиглавал алдаа өгнө —
  // tenant context-гүй холболт дээр асуулга явахаас сэргийлнэ.
  const tx: TenantTx = {
    async query<R extends QueryResultRow>(text: string, values?: readonly unknown[]) {
      if (!open) throw new Error('withTenant: transaction аль хэдийн дууссан');
      const res = await client.query<R>(text, values as unknown[] | undefined);
      return res.rows;
    },
  };

  let discard = false;
  try {
    await client.query('BEGIN');
    await client.query(SET_CONTEXT_SQL, [options.appRole, id, `${options.statementTimeoutMs}ms`]);
    const result = await fn(tx);
    open = false;
    await client.query('COMMIT');
    return result;
  } catch (err) {
    open = false;
    try {
      await client.query('ROLLBACK');
    } catch {
      // ROLLBACK бүтэлгүйтвэл холболтын төлөв тодорхойгүй — pool-д буцаахгүй, устгана.
      discard = true;
    }
    throw err;
  } finally {
    open = false;
    client.release(discard);
  }
}
